export interface VoiceStateSnapshot {
  speaking: boolean;
  ptt: boolean;
  muted: boolean;
  micActive: boolean;
  micPermission: 'unknown' | 'granted' | 'denied' | 'unavailable';
  anyRemoteSpeaking: boolean;
  localLevel: number;
  connectedPeers: string[];
}

export interface VoiceCallbacks {
  sendSignal: (msg:
    | { type: 'rtc_offer'; targetRiderId: string; sdp: RTCSessionDescriptionInit }
    | { type: 'rtc_answer'; targetRiderId: string; sdp: RTCSessionDescriptionInit }
    | { type: 'rtc_ice'; targetRiderId: string; candidate: RTCIceCandidateInit }
  ) => void;
  onVoiceStateChange: (state: VoiceStateSnapshot) => void;
}

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

interface PeerEntry {
  pc: RTCPeerConnection;
  audioEl: HTMLAudioElement;
  analyser: AnalyserNode | null;
  source: MediaStreamAudioSourceNode | null;
  dataArray: Uint8Array<ArrayBuffer> | null;
  makingOffer: boolean;
  speaking: boolean;
  lastSpokeAt: number;
  pendingCandidates: RTCIceCandidateInit[];
}

const VAD_THRESHOLD = 0.032; // RMS threshold tuned for wind/road noise rejection
const HANG_TIME_MS = 550; // Keeps ducking smooth between syllables

export class VoiceMeshController {
  private selfId: string;
  private callbacks: VoiceCallbacks;
  private audioCtx: AudioContext | null = null;
  private localStream: MediaStream | null = null;
  private localAnalyser: AnalyserNode | null = null;
  private localData: Uint8Array<ArrayBuffer> | null = null;
  private peers = new Map<string, PeerEntry>();
  private rafId: number | null = null;

  private micPermission: VoiceStateSnapshot['micPermission'] = 'unknown';
  private muted = false;
  private ptt = false;
  private localSpeaking = false;
  private lastLocalSpokeAt = 0;
  private localLevel = 0;
  private lastBroadcastKey = '';
  private destroyed = false;

  constructor(selfId: string, callbacks: VoiceCallbacks) {
    this.selfId = selfId;
    this.callbacks = callbacks;
  }

  /**
   * Called from a direct user tap (Start/Join/Enable Audio button).
   * Unlocks Web Audio playback and requests microphone access with graceful listen-only fallback.
   */
  public async unlockAndStartMic(): Promise<VoiceStateSnapshot['micPermission']> {
    if (this.destroyed) return 'unavailable';
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!this.audioCtx && AudioCtx) {
        this.audioCtx = new AudioCtx();
      }
      if (this.audioCtx && this.audioCtx.state === 'suspended') {
        await this.audioCtx.resume();
      }
    } catch {
      // Continue even if AudioContext resume is restricted
    }

    // Resume any existing remote audio elements
    for (const entry of this.peers.values()) {
      entry.audioEl.play().catch(() => {});
    }

    if (this.localStream) {
      this.applyTrackEnabled();
      this.startMeterLoop();
      this.emitState(true);
      return this.micPermission;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      this.micPermission = 'unavailable';
      this.startMeterLoop();
      this.emitState(true);
      return this.micPermission;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
        video: false,
      });
      if (this.destroyed) {
        stream.getTracks().forEach((t) => t.stop());
        return 'unavailable';
      }
      this.localStream = stream;
      this.micPermission = 'granted';
      this.setupLocalAnalyser(stream);
      this.applyTrackEnabled();

      // Attach audio track to all existing peer connections and renegotiate
      for (const [peerId, entry] of this.peers.entries()) {
        const senders = entry.pc.getSenders();
        for (const track of stream.getAudioTracks()) {
          const existing = senders.find((s) => s.track?.kind === 'audio');
          if (existing) {
            existing.replaceTrack(track).catch(() => {});
          } else {
            entry.pc.addTrack(track, stream);
          }
        }
        this.maybeNegotiate(peerId, entry);
      }
    } catch (err) {
      const name = err instanceof DOMException ? err.name : '';
      this.micPermission = name === 'NotAllowedError' || name === 'PermissionDeniedError' ? 'denied' : 'unavailable';
    }

    this.startMeterLoop();
    this.emitState(true);
    return this.micPermission;
  }

  public setMuted(muted: boolean) {
    this.muted = muted;
    this.applyTrackEnabled();
    this.emitState(true);
  }

  public setPtt(active: boolean) {
    if (this.ptt === active) return;
    this.ptt = active;
    if (active) {
      this.lastLocalSpokeAt = Date.now();
    }
    this.applyTrackEnabled();
    this.emitState(true);
  }

  public syncPeers(onlineRiderIds: string[]) {
    if (this.destroyed) return;
    const wanted = new Set(onlineRiderIds.filter((id) => id !== this.selfId));

    // Close peers that went offline
    for (const peerId of Array.from(this.peers.keys())) {
      if (!wanted.has(peerId)) {
        this.closePeer(peerId);
      }
    }

    // Create connections for newly online riders
    for (const peerId of wanted) {
      if (!this.peers.has(peerId)) {
        const entry = this.createPeer(peerId);
        // Deterministic initiator prevents dual-offer glare
        if (this.selfId > peerId) {
          this.maybeNegotiate(peerId, entry);
        }
      }
    }
    this.emitState(false);
  }

  public async handleOffer(fromRiderId: string, sdp: RTCSessionDescriptionInit) {
    if (this.destroyed) return;
    const entry = this.peers.get(fromRiderId) ?? this.createPeer(fromRiderId);
    const polite = this.selfId < fromRiderId;
    const offerCollision =
      entry.makingOffer || entry.pc.signalingState !== 'stable';

    if (offerCollision && !polite) {
      return;
    }

    try {
      await entry.pc.setRemoteDescription(new RTCSessionDescription(sdp));
      await this.flushCandidates(entry);
      const answer = await entry.pc.createAnswer();
      await entry.pc.setLocalDescription(answer);
      if (entry.pc.localDescription) {
        this.callbacks.sendSignal({
          type: 'rtc_answer',
          targetRiderId: fromRiderId,
          sdp: entry.pc.localDescription.toJSON(),
        });
      }
    } catch (err) {
      console.warn('WebRTC offer handling error:', err);
    }
  }

  public async handleAnswer(fromRiderId: string, sdp: RTCSessionDescriptionInit) {
    const entry = this.peers.get(fromRiderId);
    if (!entry) return;
    try {
      if (entry.pc.signalingState === 'have-local-offer') {
        await entry.pc.setRemoteDescription(new RTCSessionDescription(sdp));
        await this.flushCandidates(entry);
      }
    } catch (err) {
      console.warn('WebRTC answer handling error:', err);
    }
  }

  public async handleIce(fromRiderId: string, candidate: RTCIceCandidateInit) {
    const entry = this.peers.get(fromRiderId);
    if (!entry) return;
    try {
      if (entry.pc.remoteDescription) {
        await entry.pc.addIceCandidate(new RTCIceCandidate(candidate));
      } else {
        entry.pendingCandidates.push(candidate);
      }
    } catch {
      // Ignore stale ICE candidates during restart
    }
  }

  public destroy() {
    this.destroyed = true;
    if (this.rafId !== null) {
      window.clearInterval(this.rafId);
      this.rafId = null;
    }
    for (const peerId of Array.from(this.peers.keys())) {
      this.closePeer(peerId);
    }
    if (this.localStream) {
      this.localStream.getTracks().forEach((t) => t.stop());
      this.localStream = null;
    }
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
  }

  private applyTrackEnabled() {
    if (!this.localStream) return;
    // PTT overrides mute so riders can always break through
    const shouldSendAudio = this.ptt || !this.muted;
    for (const track of this.localStream.getAudioTracks()) {
      track.enabled = shouldSendAudio;
    }
  }

  private setupLocalAnalyser(stream: MediaStream) {
    if (!this.audioCtx) return;
    try {
      const source = this.audioCtx.createMediaStreamSource(stream);
      const analyser = this.audioCtx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      this.localAnalyser = analyser;
      this.localData = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
    } catch {
      this.localAnalyser = null;
    }
  }

  private createPeer(peerId: string): PeerEntry {
    const pc = new RTCPeerConnection(RTC_CONFIG);
    const audioEl = document.createElement('audio');
    audioEl.autoplay = true;
    audioEl.setAttribute('playsinline', 'true');
    audioEl.volume = 1;

    const entry: PeerEntry = {
      pc,
      audioEl,
      analyser: null,
      source: null,
      dataArray: null,
      makingOffer: false,
      speaking: false,
      lastSpokeAt: 0,
      pendingCandidates: [],
    };
    this.peers.set(peerId, entry);

    if (this.localStream) {
      for (const track of this.localStream.getAudioTracks()) {
        pc.addTrack(track, this.localStream);
      }
    } else {
      // Ensure we still negotiate receive-only audio when mic isn't granted
      pc.addTransceiver('audio', { direction: 'recvonly' });
    }

    pc.onicecandidate = (evt) => {
      if (evt.candidate) {
        this.callbacks.sendSignal({
          type: 'rtc_ice',
          targetRiderId: peerId,
          candidate: evt.candidate.toJSON(),
        });
      }
    };

    pc.ontrack = (evt) => {
      const remoteStream = evt.streams[0];
      if (!remoteStream) return;
      audioEl.srcObject = remoteStream;
      audioEl.play().catch(() => {});

      if (this.audioCtx && !entry.analyser) {
        try {
          const source = this.audioCtx.createMediaStreamSource(remoteStream);
          const analyser = this.audioCtx.createAnalyser();
          analyser.fftSize = 256;
          source.connect(analyser);
          entry.source = source;
          entry.analyser = analyser;
          entry.dataArray = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
        } catch {
          entry.analyser = null;
        }
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') {
        pc.restartIce();
        if (this.selfId > peerId) {
          this.maybeNegotiate(peerId, entry);
        }
      }
      this.emitState(false);
    };

    return entry;
  }

  private async maybeNegotiate(peerId: string, entry: PeerEntry) {
    if (this.destroyed || entry.makingOffer) return;
    try {
      entry.makingOffer = true;
      const offer = await entry.pc.createOffer({ offerToReceiveAudio: true });
      if (entry.pc.signalingState !== 'stable') return;
      await entry.pc.setLocalDescription(offer);
      if (entry.pc.localDescription) {
        this.callbacks.sendSignal({
          type: 'rtc_offer',
          targetRiderId: peerId,
          sdp: entry.pc.localDescription.toJSON(),
        });
      }
    } catch (err) {
      console.warn('WebRTC negotiate error:', err);
    } finally {
      entry.makingOffer = false;
    }
  }

  private async flushCandidates(entry: PeerEntry) {
    while (entry.pendingCandidates.length > 0) {
      const candidate = entry.pendingCandidates.shift();
      if (!candidate) continue;
      try {
        await entry.pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch {
        // Ignore invalid candidate
      }
    }
  }

  private closePeer(peerId: string) {
    const entry = this.peers.get(peerId);
    if (!entry) return;
    try {
      entry.source?.disconnect();
    } catch {}
    entry.audioEl.srcObject = null;
    entry.pc.close();
    this.peers.delete(peerId);
  }

  private computeRms(analyser: AnalyserNode | null, data: Uint8Array<ArrayBuffer> | null): number {
    if (!analyser || !data) return 0;
    analyser.getByteTimeDomainData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i++) {
      const norm = (data[i] - 128) / 128;
      sum += norm * norm;
    }
    return Math.sqrt(sum / data.length);
  }

  private startMeterLoop() {
    if (this.rafId !== null) return;
    this.rafId = window.setInterval(() => {
      if (this.destroyed) return;
      const now = Date.now();

      // Local voice activity
      let level = 0;
      const micTransmitting = Boolean(this.localStream) && (this.ptt || !this.muted);
      if (micTransmitting && this.localAnalyser && this.localData) {
        level = this.computeRms(this.localAnalyser, this.localData);
      }
      this.localLevel = level;
      if (this.ptt && micTransmitting) {
        this.lastLocalSpokeAt = now;
        this.localSpeaking = true;
      } else if (micTransmitting && level >= VAD_THRESHOLD) {
        this.lastLocalSpokeAt = now;
        this.localSpeaking = true;
      } else {
        this.localSpeaking = now - this.lastLocalSpokeAt < HANG_TIME_MS;
      }

      // Remote peer voice activity for instant ducking even before WS flag arrives
      for (const entry of this.peers.values()) {
        if (entry.analyser && entry.dataArray) {
          const rms = this.computeRms(entry.analyser, entry.dataArray);
          if (rms >= VAD_THRESHOLD) {
            entry.lastSpokeAt = now;
            entry.speaking = true;
          } else {
            entry.speaking = now - entry.lastSpokeAt < HANG_TIME_MS;
          }
        }
      }

      this.emitState(false);
    }, 100);
  }

  private emitState(force: boolean) {
    const anyRemoteSpeaking = Array.from(this.peers.values()).some((e) => e.speaking);
    const connectedPeers = Array.from(this.peers.entries())
      .filter(([, e]) => e.pc.connectionState === 'connected')
      .map(([id]) => id);

    const snapshot: VoiceStateSnapshot = {
      speaking: this.localSpeaking,
      ptt: this.ptt,
      muted: this.muted,
      micActive: Boolean(this.localStream) && (this.ptt || !this.muted),
      micPermission: this.micPermission,
      anyRemoteSpeaking,
      localLevel: this.localLevel,
      connectedPeers,
    };

    const key = `${snapshot.speaking}|${snapshot.ptt}|${snapshot.muted}|${snapshot.micActive}|${snapshot.micPermission}|${snapshot.anyRemoteSpeaking}|${connectedPeers.join(',')}`;
    if (force || key !== this.lastBroadcastKey) {
      this.lastBroadcastKey = key;
      this.callbacks.onVoiceStateChange(snapshot);
    }
  }
}
