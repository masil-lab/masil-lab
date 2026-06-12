import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { hasSupabaseConfig, supabase } from './lib/supabase';

type Player = {
  userId: string;
  nickname: string;
  x: number;
  y: number;
  lastSeen: number;
};

type ChatBalloon = {
  message: string;
  expires: number;
};

type Point = {
  x: number;
  y: number;
};

type PlayerPresence = {
  userId: string;
  nickname: string;
  x: number;
  y: number;
};

const MAP_SIZE = 2000;
const MOVE_SPEED = 4;
const CHAT_DISTANCE = 260;
const BALLOON_DURATION = 5000;
const HEARTBEAT_INTERVAL = 1000;
const PLAYER_TIMEOUT = 3500;
const PLAYER_CLEANUP_INTERVAL = 1000;
const REMOTE_INTERPOLATION = 0.22;
const DEPARTED_IGNORE_DURATION = 30000;
const DEPARTED_REVIVE_DELAY = 1500;

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

function distance(a: { x: number; y: number }, b: { x: number; y: number }) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}

function getMovementKey(event: KeyboardEvent) {
  switch (event.code) {
    case 'KeyW':
      return 'up';
    case 'KeyS':
      return 'down';
    case 'KeyA':
      return 'left';
    case 'KeyD':
      return 'right';
    default:
      return null;
  }
}

function hasActiveMovement(movement: { up: boolean; down: boolean; left: boolean; right: boolean }) {
  return movement.up || movement.down || movement.left || movement.right;
}

function App() {
  const [nameInput, setNameInput] = useState('');
  const [nickname, setNickname] = useState('');
  const [userId, setUserId] = useState<string | null>(null);
  const [player, setPlayer] = useState({ x: MAP_SIZE / 2, y: MAP_SIZE / 2 });
  const [players, setPlayers] = useState<Record<string, Player>>({});
  const [remotePositions, setRemotePositions] = useState<Record<string, Point>>({});
  const [chatText, setChatText] = useState('');
  const [balloons, setBalloons] = useState<Record<string, ChatBalloon>>({});
  const [statusMessage, setStatusMessage] = useState('서버에 연결 중입니다.');
  const movementRef = useRef({ up: false, down: false, left: false, right: false });
  const channelRef = useRef<RealtimeChannel | null>(null);
  const playerRef = useRef(player);
  const lastMoveSent = useRef<number>(0);
  const lastPresenceSent = useRef<number>(0);
  const realtimeReadyRef = useRef(false);
  const departedPlayersRef = useRef<Record<string, number>>({});

  const localNickname = nickname;

  const getDepartedAge = useCallback((remoteUserId: string) => {
    const departedAt = departedPlayersRef.current[remoteUserId];
    if (!departedAt) return null;

    const age = Date.now() - departedAt;
    if (age > DEPARTED_IGNORE_DURATION) {
      delete departedPlayersRef.current[remoteUserId];
      return null;
    }

    return age;
  }, []);

  const removeRemotePlayer = useCallback((remoteUserId: string) => {
    departedPlayersRef.current[remoteUserId] = Date.now();

    setPlayers((prev) => {
      const next = { ...prev };
      delete next[remoteUserId];
      return next;
    });

    setRemotePositions((prev) => {
      const next = { ...prev };
      delete next[remoteUserId];
      return next;
    });

    setBalloons((prev) => {
      const next = { ...prev };
      delete next[remoteUserId];
      return next;
    });
  }, []);

  const canAcceptRemoteUpdate = useCallback((remoteUserId: string) => {
    const departedAge = getDepartedAge(remoteUserId);
    if (departedAge === null) return true;
    if (departedAge <= DEPARTED_REVIVE_DELAY) return false;

    delete departedPlayersRef.current[remoteUserId];
    return true;
  }, [getDepartedAge]);

  const sendMove = useCallback((position: { x: number; y: number }, force = false) => {
    const now = Date.now();
    if (!channelRef.current || !realtimeReadyRef.current) return;
    if (!force && now - lastMoveSent.current <= 90) return;

    void channelRef.current.send({
      type: 'broadcast',
      event: 'move',
      payload: {
        userId,
        nickname: localNickname,
        x: position.x,
        y: position.y
      }
    });
    lastMoveSent.current = now;
  }, [localNickname, userId]);

  const visiblePlayers = useMemo(() => {
    const current = userId
      ? {
          [userId]: {
            userId,
            nickname: localNickname,
            x: player.x,
            y: player.y,
            lastSeen: Date.now()
          }
        }
      : {};
    const smoothedPlayers = Object.fromEntries(
      Object.entries(players).map(([id, remotePlayer]) => [
        id,
        {
          ...remotePlayer,
          x: remotePositions[id]?.x ?? remotePlayer.x,
          y: remotePositions[id]?.y ?? remotePlayer.y
        }
      ])
    );

    return { ...smoothedPlayers, ...current };
  }, [players, player, remotePositions, userId, localNickname]);

  useEffect(() => {
    if (!userId || !supabase) return;

    const channel = supabase.channel('masil-mvp-room', {
      config: {
        broadcast: { self: false },
        presence: { key: userId }
      }
    });
    channelRef.current = channel;
    realtimeReadyRef.current = false;
    let isActive = true;

    const trackSelf = (position = playerRef.current) => {
      return channel.track({
        userId,
        nickname: localNickname,
        x: position.x,
        y: position.y
      });
    };

    channel.on('presence', { event: 'sync' }, () => {
      const state = channel.presenceState<PlayerPresence>();
      const now = Date.now();

      setPlayers((prev) => {
        const next: Record<string, Player> = {};

        Object.entries(state).forEach(([presenceKey, presences]) => {
          const latest = presences[presences.length - 1];
          if (!latest || latest.userId === userId) return;

          const remoteId = latest.userId || presenceKey;
          if (getDepartedAge(remoteId) !== null) return;

          const existingPlayer = prev[remoteId];

          next[remoteId] = {
            userId: remoteId,
            nickname: latest.nickname || existingPlayer?.nickname || 'Anon',
            x: existingPlayer?.x ?? latest.x,
            y: existingPlayer?.y ?? latest.y,
            lastSeen: now
          };
        });

        return next;
      });
    });

    channel.on('presence', { event: 'leave' }, ({ leftPresences }: any) => {
      leftPresences.forEach((presence: PlayerPresence) => {
        if (presence.userId) {
          removeRemotePlayer(presence.userId);
        }
      });
    });

    channel.on('broadcast', { event: 'move' }, ({ payload }: any) => {
      if (payload.userId === userId) return;
      if (!canAcceptRemoteUpdate(payload.userId)) return;

      setPlayers((prev) => ({
        ...prev,
        [payload.userId]: {
          ...(prev[payload.userId] ?? {
            userId: payload.userId,
            nickname: payload.nickname || 'Anon',
            lastSeen: Date.now()
          }),
          userId: payload.userId,
          x: payload.x,
          y: payload.y,
          lastSeen: Date.now()
        }
      }));
    });

    channel.on('broadcast', { event: 'heartbeat' }, ({ payload }: any) => {
      if (payload.userId === userId) return;
      if (!canAcceptRemoteUpdate(payload.userId)) return;

      setPlayers((prev) => {
        const existingPlayer = prev[payload.userId];

        return {
          ...prev,
          [payload.userId]: {
            userId: payload.userId,
            nickname: payload.nickname || existingPlayer?.nickname || 'Anon',
            x: existingPlayer?.x ?? payload.x,
            y: existingPlayer?.y ?? payload.y,
            lastSeen: Date.now()
          }
        };
      });
    });

    channel.on('broadcast', { event: 'chat' }, ({ payload }: any) => {
      if (payload.userId === userId) return;
      const distanceToSender = distance(playerRef.current, { x: payload.x, y: payload.y });
      if (distanceToSender <= CHAT_DISTANCE) {
        setBalloons((prev) => ({
          ...prev,
          [payload.userId]: {
            message: payload.message.slice(0, 40),
            expires: Date.now() + BALLOON_DURATION
          }
        }));
      }
    });

    channel.on('broadcast', { event: 'leave' }, ({ payload }: any) => {
      if (payload.userId) {
        removeRemotePlayer(payload.userId);
      }
    });

    setStatusMessage('서버 연결 중...');
    channel.subscribe((status) => {
      if (!isActive) return;

      if (status === 'SUBSCRIBED') {
        void trackSelf();
        realtimeReadyRef.current = true;
        lastPresenceSent.current = Date.now();
        setStatusMessage('접속되었습니다. 다른 사용자와 실시간 동기화 중입니다.');
      }

      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        realtimeReadyRef.current = false;
        setStatusMessage('실시간 연결이 끊겼습니다. 새로고침 후 다시 시도하세요.');
      }
    });

    const heartbeatInterval = window.setInterval(() => {
      if (!realtimeReadyRef.current) return;

      const position = playerRef.current;
      void channel.send({
        type: 'broadcast',
        event: 'heartbeat',
        payload: {
          userId,
          nickname: localNickname,
          x: position.x,
          y: position.y
        }
      });
    }, HEARTBEAT_INTERVAL);

    const cleanupInterval = window.setInterval(() => {
      setPlayers((prev) => {
        const next: Record<string, Player> = {};
        const threshold = Date.now() - PLAYER_TIMEOUT;
        Object.values(prev).forEach((playerItem) => {
          if (playerItem.lastSeen >= threshold) {
            next[playerItem.userId] = playerItem;
          } else {
            departedPlayersRef.current[playerItem.userId] = Date.now();
          }
        });
        return next;
      });
    }, PLAYER_CLEANUP_INTERVAL);

    return () => {
      isActive = false;
      realtimeReadyRef.current = false;
      window.clearInterval(heartbeatInterval);
      window.clearInterval(cleanupInterval);
      void channel.untrack();
      void channel.send({ type: 'broadcast', event: 'leave', payload: { userId } });
      channel.unsubscribe();
      if (channelRef.current === channel) {
        channelRef.current = null;
      }
    };
  }, [canAcceptRemoteUpdate, getDepartedAge, removeRemotePlayer, userId, localNickname]);

  useEffect(() => {
    const updateBalloons = () => {
      setBalloons((prev) => {
        const next: Record<string, ChatBalloon> = {};
        Object.entries(prev).forEach(([id, balloon]) => {
          if (balloon.expires > Date.now()) {
            next[id] = balloon;
          }
        });
        return next;
      });
    };

    const interval = window.setInterval(updateBalloons, 500);
    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    playerRef.current = player;
  }, [player]);

  useEffect(() => {
    let animationFrame = 0;

    const tick = () => {
      setRemotePositions((prev) => {
        const next: Record<string, Point> = {};
        let changed = false;

        Object.entries(players).forEach(([id, target]) => {
          const current = prev[id] ?? { x: target.x, y: target.y };
          const dx = target.x - current.x;
          const dy = target.y - current.y;
          const distanceToTarget = Math.hypot(dx, dy);
          const shouldSnap = distanceToTarget < 0.5;

          next[id] = shouldSnap
            ? { x: target.x, y: target.y }
            : {
                x: current.x + dx * REMOTE_INTERPOLATION,
                y: current.y + dy * REMOTE_INTERPOLATION
              };

          if (
            !prev[id] ||
            Math.abs(next[id].x - current.x) > 0.01 ||
            Math.abs(next[id].y - current.y) > 0.01
          ) {
            changed = true;
          }
        });

        if (Object.keys(prev).length !== Object.keys(next).length) {
          changed = true;
        }

        return changed ? next : prev;
      });

      animationFrame = window.requestAnimationFrame(tick);
    };

    animationFrame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(animationFrame);
  }, [players]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.isContentEditable) {
        return;
      }

      if (event.repeat) return;
      const movementKey = getMovementKey(event);
      if (movementKey) {
        event.preventDefault();
        movementRef.current[movementKey] = true;
      }
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      const movementKey = getMovementKey(event);
      if (movementKey) {
        event.preventDefault();
        movementRef.current[movementKey] = false;
        if (!hasActiveMovement(movementRef.current)) {
          sendMove(playerRef.current, true);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, [sendMove]);

  useEffect(() => {
    let animationFrame = 0;

    const tick = () => {
      const movement = movementRef.current;
      if (movement.up || movement.down || movement.left || movement.right) {
        const dx = (movement.right ? 1 : 0) - (movement.left ? 1 : 0);
        const dy = (movement.down ? 1 : 0) - (movement.up ? 1 : 0);
        if (dx !== 0 || dy !== 0) {
          setPlayer((prev) => {
            const length = Math.hypot(dx, dy) || 1;
            const next = {
              x: clamp(prev.x + (dx / length) * MOVE_SPEED, 0, MAP_SIZE),
              y: clamp(prev.y + (dy / length) * MOVE_SPEED, 0, MAP_SIZE)
            };
            const now = Date.now();
            sendMove(next);
            if (channelRef.current && realtimeReadyRef.current && now - lastPresenceSent.current > 5000) {
              void channelRef.current.track({
                userId,
                nickname: localNickname,
                x: next.x,
                y: next.y
              });
              lastPresenceSent.current = now;
            }
            return next;
          });
        }
      }
      animationFrame = window.requestAnimationFrame(tick);
    };

    animationFrame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(animationFrame);
  }, [sendMove, userId, localNickname]);

  useEffect(() => {
    const sendLeave = () => {
      if (channelRef.current && userId) {
        void channelRef.current.send({ type: 'broadcast', event: 'leave', payload: { userId } });
        void channelRef.current.untrack();
      }
    };

    window.addEventListener('pagehide', sendLeave);
    window.addEventListener('beforeunload', sendLeave);
    return () => {
      window.removeEventListener('pagehide', sendLeave);
      window.removeEventListener('beforeunload', sendLeave);
    };
  }, [userId]);

  const submitLogin = (isAnonymous = false) => {
    const id = crypto.randomUUID();
    const trimmedName = nameInput.trim().slice(0, 20);
    setUserId(id);
    setNickname(
      isAnonymous
        ? `Anon${Math.floor(Math.random() * 1000)}`
        : trimmedName || `Anon${Math.floor(Math.random() * 1000)}`
    );
  };

  const handleSendChat = () => {
    const trimmed = chatText.trim().slice(0, 40);
    if (!trimmed || !userId) return;

    setBalloons((prev) => ({
      ...prev,
      [userId]: {
        message: trimmed,
        expires: Date.now() + BALLOON_DURATION
      }
    }));

    if (!realtimeReadyRef.current) {
      setStatusMessage('실시간 연결 대기 중입니다. 잠시 후 다시 시도하세요.');
      return;
    }

    channelRef.current?.send({
      type: 'broadcast',
      event: 'chat',
      payload: {
        userId,
        nickname: localNickname,
        message: trimmed,
        x: player.x,
        y: player.y
      }
    });
    setChatText('');
  };

  const playerEntries = Object.values(visiblePlayers);
  const onlineCount = playerEntries.length;

  if (!hasSupabaseConfig) {
    return (
      <div className="login-screen">
        <div className="login-card">
          <h1>MASIL MVP</h1>
          <p>Supabase 연결 정보가 아직 예시값입니다.</p>
          <p className="hint">
            `.env`의 `VITE_SUPABASE_URL`과 `VITE_SUPABASE_ANON_KEY`를 실제 프로젝트 값으로 바꾸고 dev server를 다시 시작하세요.
          </p>
        </div>
      </div>
    );
  }

  if (!userId) {
    return (
      <div className="login-screen">
        <div className="login-card">
          <h1>MASIL MVP</h1>
          <p>닉네임을 입력하거나 익명으로 입장하세요.</p>
          <input
            value={nameInput}
            onChange={(event) => setNameInput(event.target.value)}
            placeholder="닉네임 입력"
            maxLength={20}
          />
          <div className="login-actions">
            <button onClick={() => submitLogin(false)} disabled={nameInput.trim().length === 0}>
              닉네임으로 입장
            </button>
            <button onClick={() => submitLogin(true)}>익명 입장</button>
          </div>
          <p className="hint">WASD로 이동, 채팅 입력 후 Enter로 말하기</p>
        </div>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <div className="hud">
        <div>접속자: {onlineCount}</div>
        <div>닉네임: {localNickname}</div>
        <div>좌표: {Math.round(player.x)}, {Math.round(player.y)}</div>
        <div className="status">{statusMessage}</div>
      </div>

      <div className="map-view">
        <div
          className="map"
          style={{
            width: MAP_SIZE,
            height: MAP_SIZE,
            transform: `translate(calc(50vw - ${player.x}px), calc(50vh - ${player.y}px))`
          }}
        >
          {playerEntries.map((item) => {
            const isSelf = item.userId === userId;
            const balloon = balloons[item.userId];
            return (
              <div
                key={item.userId}
                className={`player-token ${isSelf ? 'self-player' : 'remote-player'}`}
                style={{ left: item.x, top: item.y }}
              >
                <div className="player-avatar" />
                <div className="player-name">{item.nickname}</div>
                {balloon ? <div className="chat-bubble">{balloon.message}</div> : null}
              </div>
            );
          })}
        </div>
      </div>

      <div className="chat-bar">
        <input
          value={chatText}
          onChange={(event) => setChatText(event.target.value.slice(0, 40))}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              handleSendChat();
            }
          }}
          placeholder="근처 사람에게 보낼 채팅 입력 (최대 40자)"
          maxLength={40}
        />
        <button onClick={handleSendChat}>전송</button>
      </div>
    </div>
  );
}

export default App;
