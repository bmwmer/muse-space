// __VOICE_TCP_BEGIN__
// Voice-call lane: RTCPeerConnection constrained to ICE-TCP, plus
// browser echo cancellation on microphone capture.
//
// Why: UDP media cannot be routed by Muse Deck (the forwarder is
// TCP-only SOCKS and Windows disables non-proxied UDP), so voice
// calls used to be blocked outright. Signaling is separate from
// media: the page can negotiate a direct ICE-TCP connection
// (active -> passive) while every UDP path stays closed. This
// wrapper therefore, without forcing any relay/TURN policy:
//   - drops STUN servers (their UDP binding requests would reveal
//     the real IP to the STUN server even if candidates were
//     filtered) and rewrites TURN urls to transport=tcp, in the
//     constructor AND in setConfiguration (getConfiguration is
//     re-sanitised on the way out);
//   - strips UDP ICE candidates locally (onicecandidate events,
//     createOffer/createAnswer/localDescription SDP) and remotely
//     (addIceCandidate, setRemoteDescription SDP), keeping TCP
//     host/srflx/relay candidates of every tcptype. Direction
//     matters in the Android tunnel lane below: the media server
//     advertises passive ICE-TCP candidates of type host (its
//     VIP) and the client's only local ICE-TCP candidate is the
//     TCP host tcptype active one, so a type-only host filter
//     removed both ends of the only pair (empty offer, no remote
//     target, "voice connected, audio failed" on device while
//     desktop worked). Local UDP host and TCP passive host
//     (LAN address) stay stripped there; local TCP active and
//     every remote candidate (the server's address) pass;
//   - never touches ufrag, fingerprint, codecs, or m-lines;
//   - filters UDP candidate stats out of getStats();
//   - merges echoCancellation/noiseSuppression as ideal:true into
//     getUserMedia audio constraints and audio-track
//     applyConstraints, so the browser AEC (which has the playout
//     reference) cannot be switched off by the page. Exact:false
//     is downgraded to ideal:true; deviceId and every other
//     constraint are preserved; audio:false is untouched.
// isBlocked() is consulted at construction and before offer/
// answer/remote-description/setConfiguration, so a live flip to
// blocked (full-block opt-out, route no longer proven, lock)
// closes the lane. __museDeckBlockVoiceCalls() additionally
// latches this page blocked and closes live calls, so an old
// page cannot start a new call in the gap before a reload
// installs the blocked script (Android full-block toggle).
// The wrapper prototype does NOT chain to the native
// RTCPeerConnection prototype: every native method/accessor is
// copied across as a closure-delegating wrapper, so walking
// Object.getPrototypeOf(pc) never reaches the native
// constructor. getUserMedia is locked on MediaDevices.prototype
// as well as the instance, for the same reason. Residual: a
// frame that never receives this script (possible for embedded
// frames on macOS/Linux desktop) keeps native WebRTC; the UI
// copy and docs say so honestly instead of claiming a hard
// block there.
// gumGate(constraints), when given, returns true to reject
// getUserMedia outright (stored mic/camera Block decision).
// This exact text is embedded by desktop isolation.rs and Android
// Isolation.kt; tests/voice-call.test.mjs asserts both copies are
// identical and executes them against fakes.
function installVoiceTcp(isBlocked, gumGate, allowUdp) {
  // allowUdp(): true only where UDP already rides the tunnel
  // (Android full-tunnel VPN / explicit Direct). Then media
  // behaves like a normal browser except local LAN host
  // candidates are stripped (see candidateAllowed for the
  // TCP-active exception); srflx shows the tunnel exit.
  // Desktop stays TCP-only.
  function udpAllowed() {
    try { return !!(allowUdp && allowUdp()); } catch (e) { return false; }
  }
  var OrigRTC = window.RTCPeerConnection || window.webkitRTCPeerConnection;
  var OrigDesc = window.RTCSessionDescription;
  var OrigIceCandidate = window.RTCIceCandidate;
  var OrigIceEvent = window.RTCPeerConnectionIceEvent;
  var live = new Set();
  var liveAudioTracks = new Set();
  var micGeneration = 0;
  var forcedBlocked = false;
  function isBlockedNow() {
    return forcedBlocked || isBlocked();
  }

  function blockedError() {
    try {
      return new DOMException(
        'Voice call is blocked by Muse Deck privacy isolation',
        'NotAllowedError'
      );
    } catch (e) {
      var err = new Error('Voice call is blocked by Muse Deck privacy isolation');
      err.name = 'NotAllowedError';
      return err;
    }
  }

  function candidateTransport(candidate) {
    if (!candidate) return null;
    var text = String(candidate).trim();
    if (text.indexOf('a=') === 0) text = text.slice(2);
    if (text.indexOf('candidate:') !== 0) return 'unknown';
    var parts = text.split(/\s+/);
    return (parts[2] || '').toLowerCase();
  }
  function isTcpCandidate(candidate) {
    return candidateTransport(candidate) === 'tcp';
  }
  function candidateType(candidate) {
    var parts = String(candidate || '').trim().split(/\s+/);
    var at = parts.indexOf('typ');
    return at >= 0 ? (parts[at + 1] || '').toLowerCase() : '';
  }
  function candidateAllowed(candidate, isRemote) {
    if (udpAllowed()) {
      // UDP rides the full tunnel. Remote candidates are the
      // server's addresses (its passive ICE-TCP VIP is type
      // host): dropping them leaves no target to connect to,
      // and they leak nothing of ours, so every well-formed
      // remote type passes. Locally, srflx/prflx/relay show
      // the tunnel exit and pass; the TCP host tcptype active
      // candidate is the client's half of the ICE-TCP pair
      // (outbound connect, discard port) and must pass or the
      // offer carries no usable candidate at all. Local UDP
      // host and TCP passive/so host carry the LAN address
      // as a reachable endpoint and never pass; anything
      // unparseable fails closed.
      var transport = candidateTransport(candidate);
      if (transport !== 'udp' && transport !== 'tcp') return false;
      var type = candidateType(candidate);
      if (type === 'srflx' || type === 'prflx' || type === 'relay') {
        return true;
      }
      if (type !== 'host') return false;
      if (isRemote) return true;
      if (transport !== 'tcp') return false;
      // First tcptype token pair decides; a later duplicate
      // ("tcptype passive ... tcptype active") must not fake
      // an active candidate past the LAN filter.
      var tokens = String(candidate).trim().split(/\s+/);
      var at = tokens.indexOf('tcptype');
      return at >= 0 && (tokens[at + 1] || '').toLowerCase() === 'active';
    }
    // Desktop TCP-only lane, direction-aware like Android: a
    // LOCAL TCP host candidate that is not tcptype active
    // (passive/so) advertises the LAN address as a reachable
    // endpoint and never passes. The local active candidate
    // (outbound connect, discard port) and every remote
    // candidate (the media server's passive VIP) still pass,
    // so the ICE-TCP pair survives.
    if (!isTcpCandidate(candidate)) return false;
    if (isRemote) return true;
    if (candidateType(candidate) !== 'host') return true;
    var localTokens = String(candidate).trim().split(/\s+/);
    var localAt = localTokens.indexOf('tcptype');
    return localAt >= 0 &&
      (localTokens[localAt + 1] || '').toLowerCase() === 'active';
  }
  // srflx/relay candidates carry raddr/rport = the LAN address
  // they were gathered from. ICE does not need it, and the
  // server must not learn it, so it is stripped from every
  // candidate that passes, on every path.
  function sanitizeCandidate(candidate) {
    return String(candidate)
      .replace(/\s+raddr\s+\S+/gi, '')
      .replace(/\s+rport\s+\S+/gi, '');
  }
  function stripSdp(sdp, isRemote) {
    if (typeof sdp !== 'string') return sdp;
    return sdp
      .split(/\r\n|\n/)
      .filter(function (line) {
        var trimmed = line.trim();
        if (trimmed.indexOf('a=candidate:') !== 0) return true;
        return candidateAllowed(trimmed.slice(2), isRemote);
      })
      .map(function (line) {
        var trimmed = line.trim();
        if (trimmed.indexOf('a=candidate:') !== 0) return line;
        return 'a=' + sanitizeCandidate(trimmed.slice(2));
      })
      .join('\r\n');
  }
  // Trickle events carry a readonly native candidate; when
  // sanitising changes the string, hand the page a fresh
  // candidate/event pair instead of the native object.
  function sanitizeIceEvent(event) {
    var candidate = event && event.candidate;
    if (!candidate || typeof candidate.candidate !== 'string') return event;
    var clean = sanitizeCandidate(candidate.candidate);
    if (clean === candidate.candidate) return event;
    var init = {
      candidate: clean,
      sdpMid: candidate.sdpMid != null ? candidate.sdpMid : null,
      sdpMLineIndex: candidate.sdpMLineIndex != null
        ? candidate.sdpMLineIndex : null,
      usernameFragment: candidate.usernameFragment != null
        ? candidate.usernameFragment : null
    };
    if (OrigIceCandidate && OrigIceEvent) {
      try {
        return new OrigIceEvent('icecandidate', {
          candidate: new OrigIceCandidate(init)
        });
      } catch (e) {}
    }
    var plain = { candidate: init.candidate, sdpMid: init.sdpMid,
      sdpMLineIndex: init.sdpMLineIndex,
      usernameFragment: init.usernameFragment,
      relatedAddress: null, relatedPort: null };
    return { type: 'icecandidate', candidate: plain };
  }
  function stripDescription(desc, isRemote) {
    if (!desc || typeof desc.sdp !== 'string') return desc;
    var clean = { type: desc.type, sdp: stripSdp(desc.sdp, isRemote) };
    if (OrigDesc) {
      try { return new OrigDesc(clean); } catch (e) { return clean; }
    }
    return clean;
  }

  function mungeIceUrl(url) {
    if (typeof url !== 'string') return null;
    var match = /^(stun|stuns|turn|turns):/i.exec(url.trim());
    if (!match) return null;
    var scheme = match[1].toLowerCase();
    // STUN is UDP-only in practice: gathering would send binding
    // requests around the route. Direct ICE-TCP needs no STUN.
    if (scheme === 'stun' || scheme === 'stuns') return null;
    // turn: force the TCP transport, keep every other parameter.
    // turns: is TLS over TCP by definition; a transport=udp
    // parameter must not survive to be honoured by a lenient
    // stack, so strip the parameter instead of rewriting it.
    var trimmed = url.trim();
    var q = trimmed.indexOf('?');
    var base = q >= 0 ? trimmed.slice(0, q) : trimmed;
    var params = q >= 0
      ? trimmed.slice(q + 1).split('&').filter(function (p) {
          return p && p.toLowerCase().indexOf('transport=') !== 0;
        })
      : [];
    if (scheme === 'turn') params.push('transport=tcp');
    return params.length ? base + '?' + params.join('&') : base;
  }
  function mungeConfig(config) {
    if (udpAllowed()) return config;
    if (!config || typeof config !== 'object') return config;
    var clean = {};
    Object.keys(config).forEach(function (key) { clean[key] = config[key]; });
    if (Array.isArray(config.iceServers)) {
      clean.iceServers = [];
      config.iceServers.forEach(function (server) {
        if (!server || typeof server !== 'object') return;
        // Legacy singular `url` is honoured by some stacks; it
        // goes through the same sanitiser and never survives
        // unsanitised next to a clean `urls`.
        var rawUrls = server.urls !== undefined ? server.urls : server.url;
        var urls = Array.isArray(rawUrls) ? rawUrls : [rawUrls];
        var kept = [];
        urls.forEach(function (url) {
          var munged = mungeIceUrl(url);
          if (munged) kept.push(munged);
        });
        if (!kept.length) return;
        var copy = {};
        Object.keys(server).forEach(function (key) { copy[key] = server[key]; });
        delete copy.url;
        copy.urls = Array.isArray(rawUrls) ? kept : kept[0];
        clean.iceServers.push(copy);
      });
    }
    return clean;
  }

  function filterStats(report) {
    if (!report || typeof report.forEach !== 'function') return report;
    // Desktop: every UDP candidate stat goes. Android tunnel
    // lane: UDP media is legitimate, but LOCAL host candidate
    // stats still carry the LAN IP, so those (and pairs naming
    // them) go instead. Remote host stats are the server's
    // address and stay, pairs naming them included.
    var dropIds = new Set();
    report.forEach(function (stat) {
      if (!stat) return;
      if (udpAllowed()) {
        if (stat.type === 'local-candidate' &&
            stat.candidateType === 'host') dropIds.add(stat.id);
      } else if (typeof stat.protocol === 'string' &&
          stat.protocol.toLowerCase() === 'udp') {
        dropIds.add(stat.id);
      }
    });
    var hasRelated = false;
    report.forEach(function (stat) {
      if (stat && (stat.relatedAddress != null ||
                   stat.relatedPort != null)) hasRelated = true;
    });
    if (!dropIds.size && !hasRelated) return report;
    var filtered = new Map();
    report.forEach(function (stat, id) {
      if (dropIds.has(id)) return;
      if (stat && (dropIds.has(stat.localCandidateId) ||
                   dropIds.has(stat.remoteCandidateId))) return;
      if (stat && (stat.relatedAddress != null ||
                   stat.relatedPort != null)) {
        var copy = {};
        Object.keys(stat).forEach(function (key) {
          if (key !== 'relatedAddress' && key !== 'relatedPort') {
            copy[key] = stat[key];
          }
        });
        filtered.set(id, copy);
        return;
      }
      filtered.set(id, stat);
    });
    return filtered;
  }

  function patchInstance(pc) {
    var pageHandler = null;
    var wrappedListeners = new Map();
    try {
      // Non-configurable: deleting this own accessor must not
      // fall through to an unfiltered handler slot.
      Object.defineProperty(pc, 'onicecandidate', {
        configurable: false,
        enumerable: true,
        get: function () { return pageHandler; },
        set: function (handler) { pageHandler = handler; }
      });
    } catch (e) {}
    if (OrigRTC) {
      var desc = Object.getOwnPropertyDescriptor(
        OrigRTC.prototype, 'onicecandidate');
      var nativeSet = desc && desc.set;
      var filtered = function (event) {
        var candidate = event && event.candidate;
        // End-of-candidates (null) always passes; the rest
        // goes through candidateAllowed as LOCAL candidates
        // (desktop TCP-only; Android tunnel srflx/relay plus
        // TCP active, LAN host never).
        if (candidate && !candidateAllowed(candidate.candidate)) return;
        if (typeof pageHandler === 'function') {
          pageHandler.call(pc, sanitizeIceEvent(event));
        }
      };
      try {
        if (nativeSet) nativeSet.call(pc, filtered);
        else pc.addEventListener('icecandidate', filtered);
      } catch (e) {}
    }
    pc.__museDeckWrappedListeners = wrappedListeners;
    return pc;
  }

  function VoiceRTC(config) {
    if (isBlockedNow()) throw blockedError();
    if (!OrigRTC) throw blockedError();
    var pc;
    try {
      pc = Reflect.construct(OrigRTC, [mungeConfig(config)], VoiceRTC);
    } catch (e) {
      // Some engines refuse subclassing RTCPeerConnection; fall
      // back to a native instance re-prototyped onto VoiceRTC so
      // instanceof and the method overrides still hold. A genuine
      // config error simply throws again from the native ctor.
      pc = new OrigRTC(mungeConfig(config));
      try { Object.setPrototypeOf(pc, VoiceRTC.prototype); } catch (e2) {}
    }
    live.add(pc);
    return patchInstance(pc);
  }

  if (OrigRTC) {
    // Deliberately NOT chained to OrigRTC.prototype: that chain
    // handed page script the native constructor (and every
    // unwrapped native method) via Object.getPrototypeOf(pc).
    // Chain to EventTarget instead and copy every native
    // method/accessor across as a delegating wrapper below.
    var eventTargetProto = window.EventTarget &&
      window.EventTarget.prototype;
    VoiceRTC.prototype = Object.create(
      eventTargetProto || Object.prototype, {
        constructor: { value: VoiceRTC, writable: true, configurable: true }
      });
    if (typeof OrigRTC.generateCertificate === 'function') {
      var nativeGenerateCertificate = OrigRTC.generateCertificate;
      VoiceRTC.generateCertificate = function () {
        return nativeGenerateCertificate.apply(OrigRTC, arguments);
      };
    }
    var proto = VoiceRTC.prototype;
    var native = OrigRTC.prototype;
    // Capture native implementations now; page script must
    // never be able to reach or swap them later.
    var nativeFns = {};
    ['createOffer', 'createAnswer', 'setLocalDescription',
     'setRemoteDescription', 'addIceCandidate', 'getStats',
     'close', 'addEventListener', 'removeEventListener',
     'setConfiguration', 'getConfiguration'
    ].forEach(function (name) {
      if (typeof native[name] === 'function') nativeFns[name] = native[name];
    });

    function guardPromise() {
      return isBlockedNow() ? Promise.reject(blockedError()) : null;
    }
    function wrapDescriptionPromise(result, callback) {
      if (result && typeof result.then === 'function') {
        return result.then(stripDescription);
      }
      return result;
    }
    ['createOffer', 'createAnswer'].forEach(function (name) {
      proto[name] = function () {
        var blocked = guardPromise();
        if (blocked) return blocked;
        var args = Array.prototype.slice.call(arguments);
        if (typeof args[0] === 'function') {
          var success = args[0];
          args[0] = function (desc) { success(stripDescription(desc)); };
          return nativeFns[name].apply(this, args);
        }
        return wrapDescriptionPromise(nativeFns[name].apply(this, args));
      };
    });
    proto.setLocalDescription = function (desc) {
      var blocked = guardPromise();
      if (blocked) return blocked;
      if (desc && typeof desc.sdp === 'string') {
        return nativeFns.setLocalDescription.call(this, stripDescription(desc));
      }
      return nativeFns.setLocalDescription.apply(this, arguments);
    };
    proto.setRemoteDescription = function (desc) {
      var blocked = guardPromise();
      if (blocked) return blocked;
      if (desc && typeof desc.sdp === 'string') {
        return nativeFns.setRemoteDescription.call(
          this, stripDescription(desc, true));
      }
      return nativeFns.setRemoteDescription.apply(this, arguments);
    };
    proto.addIceCandidate = function (candidate) {
      var blocked = guardPromise();
      if (blocked) return blocked;
      // Coerce once: a non-string candidate whose toString()
      // flips between the check below and sanitizeCandidate
      // would smuggle a different candidate to native.
      var rawText = candidate ? candidate.candidate : null;
      var text = rawText != null ? String(rawText) : rawText;
      // Null/empty candidate is the end-of-candidates signal.
      // Remote direction: server host candidates are the call
      // target (passive ICE-TCP VIP), never a leak of ours.
      if (text && !candidateAllowed(text, true)) {
        var success = arguments[1];
        if (typeof success === 'function') {
          setTimeout(function () { success(); }, 0);
          return undefined;
        }
        return Promise.resolve();
      }
      // Forward a plain copy read once: a getter on the original
      // object could answer TCP to the check above and UDP to the
      // native WebIDL conversion (TOCTOU).
      var copy = candidate ? {
        candidate: text ? sanitizeCandidate(text) : '',
        sdpMid: candidate.sdpMid != null ? candidate.sdpMid : null,
        sdpMLineIndex: candidate.sdpMLineIndex != null ? candidate.sdpMLineIndex : null,
        usernameFragment: candidate.usernameFragment != null ? candidate.usernameFragment : null
      } : null;
      var rest = Array.prototype.slice.call(arguments, 1);
      return nativeFns.addIceCandidate.apply(this, [copy].concat(rest));
    };
    // setConfiguration re-opens the ICE server list after
    // construction; it gets exactly the constructor sanitiser
    // (STUN dropped, TURN forced to TCP), and the blocked lane
    // refuses it like an offer.
    if (nativeFns.setConfiguration) {
      proto.setConfiguration = function (config) {
        if (isBlockedNow()) throw blockedError();
        return nativeFns.setConfiguration.call(this, mungeConfig(config));
      };
    }
    if (nativeFns.getConfiguration) {
      proto.getConfiguration = function () {
        return mungeConfig(nativeFns.getConfiguration.call(this));
      };
    }
    proto.getStats = function () {
      var args = Array.prototype.slice.call(arguments);
      var selector = null;
      var callback = null;
      args.forEach(function (arg) {
        if (typeof arg === 'function') callback = arg;
        else if (arg) selector = arg;
      });
      if (callback) {
        var self = this;
        var promise = nativeFns.getStats.call(self, selector);
        if (promise && typeof promise.then === 'function') {
          promise.then(function (report) {
            callback(filterStats(report));
          }, function () { callback(new Map()); });
        }
        return undefined;
      }
      var result = nativeFns.getStats.apply(this, args);
      if (result && typeof result.then === 'function') {
        return result.then(filterStats);
      }
      return result;
    };
    proto.close = function () {
      live.delete(this);
      return nativeFns.close.apply(this, arguments);
    };
    proto.addEventListener = function (type, listener, options) {
      if (type === 'icecandidate' && typeof listener === 'function') {
        var map = this.__museDeckWrappedListeners;
        if (map && !map.has(listener)) {
          var self = this;
          map.set(listener, function (event) {
            var candidate = event && event.candidate;
            if (candidate && !candidateAllowed(candidate.candidate)) return;
            listener.call(self, sanitizeIceEvent(event));
          });
        }
        return nativeFns.addEventListener.call(
          this, type, map ? map.get(listener) : listener, options);
      }
      return nativeFns.addEventListener.apply(this, arguments);
    };
    proto.removeEventListener = function (type, listener, options) {
      if (type === 'icecandidate') {
        var map = this.__museDeckWrappedListeners;
        var wrapped = map && map.get(listener);
        if (wrapped) {
          map.delete(listener);
          return nativeFns.removeEventListener.call(
            this, type, wrapped, options);
        }
      }
      return nativeFns.removeEventListener.apply(this, arguments);
    };
    ['localDescription', 'currentLocalDescription',
     'pendingLocalDescription', 'remoteDescription',
     'currentRemoteDescription', 'pendingRemoteDescription'
    ].forEach(function (name) {
      var desc = Object.getOwnPropertyDescriptor(native, name);
      if (!desc || typeof desc.get !== 'function') return;
      var isRemote = name.indexOf('emoteDescription') >= 0;
      Object.defineProperty(proto, name, {
        configurable: true,
        enumerable: true,
        get: function () {
          return stripDescription(desc.get.call(this), isRemote);
        }
      });
    });
    // Copy every remaining native method/accessor (signaling
    // state, transceivers, data channels, on* handlers, ...)
    // as a closure-delegating wrapper. The native functions
    // themselves are never exposed, and the prototype chain
    // above this object is EventTarget, not the native
    // RTCPeerConnection prototype, so the native constructor
    // is not recoverable from an instance.
    var level = native;
    while (level && level !== Object.prototype &&
           level !== eventTargetProto) {
      var names = Object.getOwnPropertyNames(level);
      if (Object.getOwnPropertySymbols) {
        names = names.concat(Object.getOwnPropertySymbols(level));
      }
      names.forEach(function (name) {
        if (name === 'constructor') return;
        if (Object.prototype.hasOwnProperty.call(proto, name)) return;
        var desc = Object.getOwnPropertyDescriptor(level, name);
        if (!desc) return;
        if (typeof desc.get === 'function' ||
            typeof desc.set === 'function') {
          var nativeGet = desc.get;
          var nativeSet = desc.set;
          Object.defineProperty(proto, name, {
            configurable: desc.configurable,
            enumerable: desc.enumerable,
            get: nativeGet ? function () {
              return nativeGet.call(this);
            } : undefined,
            set: nativeSet ? function (value) {
              return nativeSet.call(this, value);
            } : undefined
          });
        } else if (typeof desc.value === 'function') {
          var nativeFn = desc.value;
          Object.defineProperty(proto, name, {
            configurable: desc.configurable,
            enumerable: desc.enumerable,
            writable: desc.writable,
            value: function () {
              return nativeFn.apply(this, arguments);
            }
          });
        } else {
          Object.defineProperty(proto, name, desc);
        }
      });
      level = Object.getPrototypeOf(level);
    }
  }

  function lockValue(target, name, value) {
    try {
      Object.defineProperty(target, name, {
        value: value, writable: false, configurable: false
      });
    } catch (e) {
      try { target[name] = value; } catch (e2) {}
    }
  }
  lockValue(window, 'RTCPeerConnection', VoiceRTC);
  lockValue(window, 'webkitRTCPeerConnection', VoiceRTC);
  function stopTracks(tracks) {
    tracks.forEach(function (track) {
      liveAudioTracks.delete(track);
      try { track.stop(); } catch (e) {}
    });
  }
  // A pending request rejected here never reaches the
  // camera lane, so stopping only audio would leak a live
  // camera from an audio+video stream. The rejecting lane
  // stops every track of the stream.
  function stopAllTracks(stream) {
    var tracks = [];
    try { tracks = stream.getTracks(); } catch (e) {}
    if (!tracks || !tracks.length) {
      tracks = [];
      try { tracks = tracks.concat(stream.getAudioTracks()); } catch (e) {}
      try { tracks = tracks.concat(stream.getVideoTracks()); } catch (e) {}
    }
    stopTracks(tracks);
  }
  function closeLiveCalls() {
    var pcs = Array.from(live);
    live.clear();
    // pc.close() does not stop the mic, so stop the call's own
    // sender tracks. Dictation streams (no PeerConnection)
    // survive a route flap / voice-block toggle.
    var callTracks = [];
    pcs.forEach(function (pc) {
      try {
        pc.getSenders().forEach(function (sender) {
          if (sender.track && sender.track.kind === 'audio') {
            callTracks.push(sender.track);
          }
        });
      } catch (e) {}
      try { pc.close(); } catch (e) {}
    });
    stopTracks(callTracks);
  }
  lockValue(window, '__museDeckCloseVoiceCalls', closeLiveCalls);
  // Leaving the account releases every mic track: a background
  // account holding one makes the next call fail
  // NotReadableError ("microphone unavailable, close other
  // apps") even though Deck itself is the holder. The
  // generation bump also kills a getUserMedia still pending
  // at switch time when it resolves afterwards.
  lockValue(window, '__museDeckReleaseMic', function () {
    micGeneration++;
    closeLiveCalls();
    stopTracks(Array.from(liveAudioTracks));
  });
  // Latch this page blocked AND close live calls: the old page
  // cannot start a new call while a reload installs the
  // blocked script (or while no reload happens at all).
  lockValue(window, '__museDeckBlockVoiceCalls', function () {
    forcedBlocked = true;
    closeLiveCalls();
  });

  // --- Microphone AEC: the browser canceller has the playout
  // reference, so it is the only AEC that can work for a call.
  function mergeAecValue(value) {
    if (value === undefined || value === false) return { ideal: true };
    if (value === true) return true;
    if (value && typeof value === 'object') {
      var copy = {};
      Object.keys(value).forEach(function (key) { copy[key] = value[key]; });
      if (copy.exact === false) {
        delete copy.exact;
        copy.ideal = true;
      } else if (copy.ideal === false) {
        copy.ideal = true;
      } else if (copy.exact === undefined && copy.ideal === undefined) {
        copy.ideal = true;
      }
      return copy;
    }
    return { ideal: true };
  }
  function mergeAudioConstraints(audio) {
    if (audio === true) {
      return {
        echoCancellation: { ideal: true },
        noiseSuppression: { ideal: true }
      };
    }
    var copy = {};
    Object.keys(audio).forEach(function (key) { copy[key] = audio[key]; });
    copy.echoCancellation = mergeAecValue(audio.echoCancellation);
    copy.noiseSuppression = mergeAecValue(audio.noiseSuppression);
    if (Array.isArray(audio.advanced)) {
      copy.advanced = audio.advanced.map(function (entry) {
        if (!entry || typeof entry !== 'object') return entry;
        var entryCopy = {};
        Object.keys(entry).forEach(function (key) {
          entryCopy[key] = entry[key];
        });
        if ('echoCancellation' in entryCopy) {
          entryCopy.echoCancellation =
            mergeAecValue(entryCopy.echoCancellation);
        }
        if ('noiseSuppression' in entryCopy) {
          entryCopy.noiseSuppression =
            mergeAecValue(entryCopy.noiseSuppression);
        }
        return entryCopy;
      });
    }
    return copy;
  }
  function mergeConstraints(constraints) {
    if (!constraints || typeof constraints !== 'object') return constraints;
    if (!constraints.audio) return constraints;
    var copy = {};
    Object.keys(constraints).forEach(function (key) {
      copy[key] = constraints[key];
    });
    copy.audio = mergeAudioConstraints(constraints.audio);
    return copy;
  }

  try {
    var mediaDevices = navigator.mediaDevices;
    var mediaDevicesProto = window.MediaDevices &&
      window.MediaDevices.prototype;
    // Capture from the prototype when there is one: locking
    // only the instance left the native function reachable (and
    // callable, AEC-free) through
    // Object.getPrototypeOf(navigator.mediaDevices).
    var origGUM = (mediaDevicesProto &&
        mediaDevicesProto.getUserMedia) ||
      (mediaDevices && mediaDevices.getUserMedia);
    if (typeof origGUM === 'function') {
      var gumWrapper = function (constraints) {
        if (gumGate && gumGate(constraints)) {
          var denied;
          try {
            denied = new DOMException('Permission denied', 'NotAllowedError');
          } catch (e) {
            denied = new Error('Permission denied');
            denied.name = 'NotAllowedError';
          }
          return Promise.reject(denied);
        }
        var generation = micGeneration;
        return origGUM.call(
          this && this.getUserMedia ? this : mediaDevices,
          mergeConstraints(constraints)).then(function (stream) {
          var tracks = [];
          try { tracks = stream.getAudioTracks(); } catch (e) {}
          if (generation !== micGeneration) {
            stopAllTracks(stream);
            var denied;
            try {
              denied = new DOMException(
                'Permission denied', 'NotAllowedError');
            } catch (e) {
              denied = new Error('Permission denied');
              denied.name = 'NotAllowedError';
            }
            throw denied;
          }
          tracks.forEach(function (track) {
            liveAudioTracks.add(track);
            track.addEventListener('ended', function () {
              liveAudioTracks.delete(track);
            });
          });
          return stream;
        });
      };
      if (mediaDevicesProto) {
        lockValue(mediaDevicesProto, 'getUserMedia', gumWrapper);
      }
      if (mediaDevices) lockValue(mediaDevices, 'getUserMedia', gumWrapper);
    }
  } catch (e) {}
  try {
    var navigatorProto = window.Navigator && window.Navigator.prototype;
    ['getUserMedia', 'webkitGetUserMedia'].forEach(function (name) {
      var legacy = (navigatorProto && navigatorProto[name]) ||
        navigator[name];
      if (typeof legacy !== 'function') return;
      var legacyWrapper = function (constraints, success, error) {
        if (gumGate && gumGate(constraints)) {
          if (typeof error === 'function') {
            setTimeout(function () { error(blockedError()); }, 0);
          }
          return;
        }
        var generation = micGeneration;
        return legacy.call(
          navigator, mergeConstraints(constraints),
          function (stream) {
            var tracks = [];
            try { tracks = stream.getAudioTracks(); } catch (e) {}
            if (generation !== micGeneration) {
              stopAllTracks(stream);
              if (typeof error === 'function') {
                error(blockedError());
              }
              return;
            }
            tracks.forEach(function (track) {
              liveAudioTracks.add(track);
            });
            if (typeof success === 'function') success(stream);
          }, error);
      };
      if (navigatorProto && navigatorProto[name]) {
        lockValue(navigatorProto, name, legacyWrapper);
      }
      if (navigator[name]) lockValue(navigator, name, legacyWrapper);
    });
  } catch (e) {}
  try {
    if (window.MediaStreamTrack &&
        window.MediaStreamTrack.prototype.applyConstraints) {
      var origApply = window.MediaStreamTrack.prototype.applyConstraints;
      lockValue(
        window.MediaStreamTrack.prototype, 'applyConstraints',
        function (constraints) {
          if (this && this.kind === 'audio') {
            var merged = mergeAudioConstraints(
              constraints && typeof constraints === 'object'
                ? constraints : {});
            return origApply.call(this, merged);
          }
          return origApply.apply(this, arguments);
        });
    }
  } catch (e) {}
}
// __VOICE_TCP_END__
