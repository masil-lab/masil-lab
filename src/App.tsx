import { useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from './lib/supabase';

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

const MAP_SIZE = 2000;
const MOVE_SPEED = 4;
const CHAT_DISTANCE = 260;
const BALLOON_DURATION = 5000;

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

function distance(a: { x: number; y: number }, b: { x: number; y: number }) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}

function App() {
  const [nameInput, setNameInput] = useState('');
  const [nickname, setNickname] = useState('');
  const [userId, setUserId] = useState<string | null>(null);
  const [player, setPlayer] = useState({ x: MAP_SIZE / 2, y: MAP_SIZE / 2 });
  const [players, setPlayers] = useState<Record<string, Player>>({});
  const [chatText, setChatText] = useState('');
  const [balloons, setBalloons] = useState<Record<string, ChatBalloon>>({});
  const [statusMessage, setStatusMessage] = useState('서버에 연결 중입니다.');
  const movementRef = useRef({ up: false, down: false, left: false, right: false });
  const channelRef = useRef<any>(null);
  const playerRef = useRef(player);
  const lastMoveSent = useRef<number>(0);

  const localNickname = nickname;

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
    return { ...players, ...current };
  }, [players, player, userId, localNickname]);

  useEffect(() => {
    if (!userId) return;

    const channel = supabase.channel('masil-mvp-room');
    channelRef.current = channel;

    const sendEvent = (event: string, payload: any) => {
      channel.send({ type: 'broadcast', event, payload });
    };

    channel.on('broadcast', { event: 'join' }, ({ payload }: any) => {
      if (payload.userId === userId) return;
      setPlayers((prev) => ({
        ...prev,
        [payload.userId]: {
          userId: payload.userId,
          nickname: payload.nickname,
          x: payload.x,
          y: payload.y,
          lastSeen: Date.now()
        }
      }));
    });

    channel.on('broadcast', { event: 'move' }, ({ payload }: any) => {
      if (payload.userId === userId) return;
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
      setPlayers((prev) => {
        const next = { ...prev };
        delete next[payload.userId];
        return next;
      });
    });

    (async () => {
      setStatusMessage('서버 연결 중...');
      const { error } = await channel.subscribe();
      if (error) {
        setStatusMessage('실시간 연결에 실패했습니다.');
        return;
      }
      setStatusMessage('접속되었습니다. 다른 사용자와 실시간 동기화 중입니다.');
      sendEvent('join', {
        userId,
        nickname: localNickname,
        x: player.x,
        y: player.y
      });
    })();

    const cleanupInterval = window.setInterval(() => {
      setPlayers((prev) => {
        const next: Record<string, Player> = {};
        const threshold = Date.now() - 25000;
        Object.values(prev).forEach((playerItem) => {
          if (playerItem.lastSeen >= threshold) {
            next[playerItem.userId] = playerItem;
          }
        });
        return next;
      });
    }, 5000);

    return () => {
      window.clearInterval(cleanupInterval);
      sendEvent('leave', { userId });
      channel.unsubscribe();
    };
  }, [userId, localNickname]);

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
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) return;
      switch (event.key.toLowerCase()) {
        case 'w':
          movementRef.current.up = true;
          break;
        case 's':
          movementRef.current.down = true;
          break;
        case 'a':
          movementRef.current.left = true;
          break;
        case 'd':
          movementRef.current.right = true;
          break;
      }
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      switch (event.key.toLowerCase()) {
        case 'w':
          movementRef.current.up = false;
          break;
        case 's':
          movementRef.current.down = false;
          break;
        case 'a':
          movementRef.current.left = false;
          break;
        case 'd':
          movementRef.current.right = false;
          break;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, []);

  useEffect(() => {
    let animationFrame = 0;

    const tick = () => {
      const movement = movementRef.current;
      if (movement.up || movement.down || movement.left || movement.right) {
        const dx = (movement.right ? 1 : 0) - (movement.left ? 1 : 0);
        const dy = (movement.down ? 1 : 0) - (movement.up ? 1 : 0);
        if (dx !== 0 || dy !== 0) {
          setPlayer((prev) => {
            const next = {
              x: clamp(prev.x + dx * MOVE_SPEED, 0, MAP_SIZE),
              y: clamp(prev.y + dy * MOVE_SPEED, 0, MAP_SIZE)
            };
            const now = Date.now();
            if (channelRef.current && now - lastMoveSent.current > 90) {
              channelRef.current.send({
                type: 'broadcast',
                event: 'move',
                payload: {
                  userId,
                  nickname: localNickname,
                  x: next.x,
                  y: next.y
                }
              });
              lastMoveSent.current = now;
            }
            return next;
          });
        }
      }
      animationFrame = window.requestAnimationFrame(tick);
    };

    animationFrame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(animationFrame);
  }, [userId, localNickname]);

  useEffect(() => {
    const handleBeforeUnload = () => {
      if (channelRef.current && userId) {
        channelRef.current.send({ type: 'broadcast', event: 'leave', payload: { userId } });
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [userId]);

  const submitLogin = (isAnonymous = false) => {
    const id = crypto.randomUUID();
    setUserId(id);
    setNickname(
      isAnonymous
        ? `Anon${Math.floor(Math.random() * 1000)}`
        : nameInput.trim().slice(0, 20)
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
