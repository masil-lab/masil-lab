## MASIL MVP

온라인 동네 컨셉의 실시간 채팅 공간 검증용 프로토타입입니다.

### 포함된 기능

- 닉네임 또는 익명 입장
- 2000x2000 단일 맵
- WASD 이동과 플레이어 추적 카메라
- Supabase Realtime Presence 기반 접속자 입장/퇴장 처리
- Supabase Realtime Broadcast 기반 위치 동기화
- 반경 260px 근접 채팅
- 캐릭터 머리 위 5초 말풍선
- 접속자 수, 닉네임, 현재 좌표 표시

### 실행

```bash
npm install
npm run dev
```

`.env` 파일에 Supabase 프로젝트 값을 설정해야 합니다.

```bash
VITE_SUPABASE_URL=https://your-project-id.supabase.co
VITE_SUPABASE_ANON_KEY=your-anon-key
```

Supabase 프로젝트에서 Realtime이 켜져 있으면 별도 테이블 없이 동작합니다.
