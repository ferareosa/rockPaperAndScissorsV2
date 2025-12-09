import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Firestore,
  type DocumentData,
  type FirestoreError,
  type Transaction,
  type Unsubscribe,
} from "firebase/firestore";
import { initFirebaseClient } from "../lib/firebase.client";
import {
  evaluateRound,
  getRandomMove,
} from "../controllers/Game";
import type {
  Choice,
  Move,
  PlayerID,
  RoomDirectoryEntry,
  RoomPlayer,
  RoomSnapshot,
} from "../types";

const ROOMS_COLLECTION = "rooms";
const BOT_ID: PlayerID = "cpu-nova";
const BOT_NAME = "CPU Nova";
const MAX_HUMAN_PLAYERS = 4;
const LOBBY_ROOMS_LIMIT = 12;
const ROOM_IDLE_TIMEOUT_MS = 1000 * 60 * 120; // 2 horas
const AUTO_BOT_PREFIX = "cpu-auto";
const AUTO_BOT_NAMES = ["CPU Prisma", "CPU Aurora", "CPU Vector", "CPU Lumen"];

const ensureDb = async (): Promise<Firestore> => {
  const { db } = await initFirebaseClient();
  if (!db) {
    throw new Error("Firebase no disponible");
  }
  return db;
};

const generateRoomCode = () => {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 4; i++) {
    code += alphabet.charAt(Math.floor(Math.random() * alphabet.length));
  }
  return code;
};

const generatePlayerId = (): PlayerID => {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
};

const normalizeName = (name: string) =>
  name.trim().length ? name.trim() : "Jugador anónimo";

const hashPassword = async (password: string) => {
  if (!password.trim()) return "";
  if (typeof window === "undefined" || !window.crypto?.subtle) {
    return password;
  }
  const encoder = new TextEncoder();
  const data = encoder.encode(password);
  const hashBuffer = await window.crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hashBuffer))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
};

const getHumanCount = (players: Record<PlayerID, RoomPlayer> | undefined) =>
  Object.values(players || {}).filter((player) => !player.isBot).length;

const timestampToMillis = (value: unknown): number | null => {
  if (!value) return null;
  if (typeof value === "number") return value;
  if (
    typeof value === "object" &&
    value !== null &&
    "toMillis" in value &&
    typeof (value as { toMillis: () => number }).toMillis === "function"
  ) {
    return (value as { toMillis: () => number }).toMillis();
  }
  if (
    typeof value === "object" &&
    value !== null &&
    "seconds" in value &&
    typeof (value as { seconds: number }).seconds === "number"
  ) {
    const ts = value as { seconds: number; nanoseconds?: number };
    return ts.seconds * 1000 + Math.floor((ts.nanoseconds ?? 0) / 1_000_000);
  }
  return null;
};

const shouldAutoDeleteRoom = (room: RoomSnapshot) => {
  const humanCount = getHumanCount(room.players);
  if (humanCount === 0) return true;
  const updatedAtMillis = timestampToMillis(room.updatedAt);
  if (!updatedAtMillis) return false;
  return Date.now() - updatedAtMillis > ROOM_IDLE_TIMEOUT_MS;
};

const pruneRoomIfNeeded = async (db: Firestore, code: string) => {
  const roomRef = getRoomRef(db, code);
  await runTransaction(db, async (txn: Transaction) => {
    const snap = await txn.get(roomRef);
    if (!snap.exists()) return;
    const data = snap.data() as RoomSnapshot;
    if (shouldAutoDeleteRoom(data)) {
      txn.delete(roomRef);
    }
  });
};

export type RoomSubscription = {
  unsubscribe: Unsubscribe;
};

export type RoomDirectorySubscription = {
  unsubscribe: Unsubscribe;
};

const getRoomRef = (db: Firestore, code: string) =>
  doc(collection(db, ROOMS_COLLECTION), code.toUpperCase());

const mapPlayers = (
  players: Record<PlayerID, RoomPlayer> | undefined
): Record<PlayerID, RoomPlayer> => {
  if (!players) return {} as Record<PlayerID, RoomPlayer>;
  return players;
};

const getHumanPlayers = (players: Record<PlayerID, RoomPlayer> | undefined) =>
  Object.values(players || {}).filter((player) => !player.isBot);

const areAllHumansReady = (players: Record<PlayerID, RoomPlayer> | undefined) => {
  const humans = getHumanPlayers(players);
  if (!humans.length) {
    return false;
  }
  return humans.every((player) => Boolean(player.selection));
};

const parseAutoBotIndex = (id: PlayerID): number | null => {
  const match = id.match(/^cpu-auto-(\d+)$/);
  return match ? Number(match[1]) : null;
};

const createAutoBotPlayer = (index: number): RoomPlayer => {
  const labelIndex = (index - 1) % AUTO_BOT_NAMES.length;
  const batch = Math.floor((index - 1) / AUTO_BOT_NAMES.length) + 1;
  return {
    id: `${AUTO_BOT_PREFIX}-${index}`,
    name: `${AUTO_BOT_NAMES[labelIndex]} ${batch}`,
    score: 0,
    isBot: true,
    selection: null,
    joinedAt: Date.now(),
  };
};

const ensureAutoBotsForRound = (
  players: Record<PlayerID, RoomPlayer>,
  targetTotal: number
) => {
  if (Object.keys(players).length >= targetTotal) {
    return;
  }
  const existingIndexes = Object.keys(players)
    .map(parseAutoBotIndex)
    .filter((value): value is number => typeof value === "number");
  let nextIndex = existingIndexes.length
    ? Math.max(...existingIndexes) + 1
    : 1;
  while (Object.keys(players).length < targetTotal) {
    const bot = createAutoBotPlayer(nextIndex++);
    players[bot.id] = bot;
  }
};

const removeAutoBots = (players: Record<PlayerID, RoomPlayer>) => {
  Object.keys(players).forEach((id) => {
    if (parseAutoBotIndex(id) !== null) {
      delete players[id];
    }
  });
};

const hasMinimumParticipants = (
  players: Record<PlayerID, RoomPlayer>,
  includeBot: boolean
) => {
  const humans = getHumanPlayers(players);
  return includeBot ? humans.length >= 1 : humans.length >= 2;
};

const ensurePrimaryBotPresence = (
  players: Record<PlayerID, RoomPlayer>,
  includeBot: boolean
) => {
  if (!includeBot) {
    return;
  }
  if (players[BOT_ID]) {
    return;
  }
  players[BOT_ID] = {
    id: BOT_ID,
    name: BOT_NAME,
    score: 0,
    isBot: true,
    selection: null,
    joinedAt: Date.now(),
  };
};

const ensureBotSelections = (players: Record<PlayerID, RoomPlayer>) => {
  Object.values(players).forEach((player) => {
    if (player.isBot && !player.selection) {
      player.selection = getRandomMove();
    }
  });
};

const buildChoicesFromPlayers = (players: Record<PlayerID, RoomPlayer>) =>
  Object.values(players)
    .filter((player) => Boolean(player.selection))
    .map((player) => ({
      id: player.id,
      move: player.selection as Move,
    }));

const buildNarrative = (
  round: number,
  evaluation: ReturnType<typeof evaluateRound>,
  players: Record<PlayerID, RoomPlayer>
) => {
  const winners = evaluation.winners
    .map((id) => players[id]?.name)
    .filter(Boolean)
    .join(" & ");

  const headline = evaluation.isDraw
    ? "Empate perfecto"
    : evaluation.winners.length === 1
    ? `${winners} domina la arena`
    : `Victoria compartida de ${winners}`;

  const flavor = evaluation.isDraw
    ? "Nadie cede terreno; preparen otra batalla."
    : `La mano ganadora fue ${evaluation.winners
        .map((id) => players[id]?.selection)
        .filter(Boolean)
        .join(" y ")}.`;

  const breakdown = evaluation.deltas.map((entry) => ({
    id: entry.id,
    move: entry.move,
    delta: entry.delta,
    name: players[entry.id]?.name || `Jugador ${entry.id}`,
  }));

  return {
    round,
    headline,
    flavor,
    breakdown,
  };
};

export const createRoom = async (playerName: string, password?: string) => {
  const db = await ensureDb();
  const code = generateRoomCode();
  const playerId = generatePlayerId();
  const player: RoomPlayer = {
    id: playerId,
    name: normalizeName(playerName) || `Host ${code}`,
    score: 0,
    isBot: false,
    selection: null,
    joinedAt: Date.now(),
  };

  const roomRef = getRoomRef(db, code);
  const passwordHash = password ? await hashPassword(password) : "";
  const requiresPassword = Boolean(passwordHash);
  await setDoc(roomRef, {
    code,
    hostId: playerId,
    includeBot: false,
    roundNumber: 1,
    status: "lobby",
    latestResult: null,
    players: { [playerId]: player },
    maxPlayers: MAX_HUMAN_PLAYERS,
    requiresPassword,
    passwordHash: requiresPassword ? passwordHash : null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  return { code, playerId };
};

export const joinRoom = async (code: string, playerName: string, password?: string) => {
  const db = await ensureDb();
  const normalizedCode = code.toUpperCase();
  const roomRef = getRoomRef(db, normalizedCode);
  const newPlayer: RoomPlayer = {
    id: generatePlayerId(),
    name: normalizeName(playerName),
    score: 0,
    isBot: false,
    selection: null,
    joinedAt: Date.now(),
  };

  await runTransaction(db, async (txn: Transaction) => {
    const snap = await txn.get(roomRef);
    if (!snap.exists()) {
      throw new Error("La sala no existe");
    }
    const data = snap.data() as RoomSnapshot;
    if (data.requiresPassword) {
      if (!password) {
        throw new Error("Esta sala requiere contraseña");
      }
      const incomingHash = await hashPassword(password);
      if (!data.passwordHash || incomingHash !== data.passwordHash) {
        throw new Error("Contraseña incorrecta");
      }
    }
    const maxAllowed = data.maxPlayers ?? MAX_HUMAN_PLAYERS;
    const currentHumans = getHumanCount(data.players);
    if (currentHumans >= maxAllowed) {
      throw new Error(`La sala está llena (máximo ${maxAllowed} personas)`);
    }
    txn.update(roomRef, {
      [`players.${newPlayer.id}`]: newPlayer,
      updatedAt: serverTimestamp(),
    });
  });

  return { code: normalizedCode, playerId: newPlayer.id };
};

export const subscribeToRoom = async (
  code: string,
  onData: (room: RoomSnapshot | null) => void,
  onError?: (error: Error) => void
): Promise<RoomSubscription> => {
  const db = await ensureDb();
  const roomRef = getRoomRef(db, code);
  const unsubscribe = onSnapshot(roomRef, {
    next: (snapshot) => {
      if (!snapshot.exists()) {
        onData(null);
        return;
      }
      const data = snapshot.data() as RoomSnapshot;
      if (shouldAutoDeleteRoom(data)) {
        void pruneRoomIfNeeded(db, code);
        onData(null);
        return;
      }
      onData({
        ...data,
        players: mapPlayers(data.players),
        maxPlayers: data.maxPlayers ?? MAX_HUMAN_PLAYERS,
        requiresPassword: Boolean(data.requiresPassword),
      });
    },
    error: (error: FirestoreError) => {
      onError?.(error);
    },
  });

  return { unsubscribe };
};

export const subscribeToLobbyRooms = async (
  onData: (rooms: RoomDirectoryEntry[]) => void,
  onError?: (error: Error) => void
): Promise<RoomDirectorySubscription> => {
  const db = await ensureDb();
  const roomsQuery = query(
    collection(db, ROOMS_COLLECTION),
    where("status", "==", "lobby"),
    orderBy("updatedAt", "desc"),
    limit(LOBBY_ROOMS_LIMIT)
  );

  const unsubscribe = onSnapshot(roomsQuery, {
    next: (snapshot) => {
      const payload = snapshot.docs
        .map((docSnap) => {
          const data = docSnap.data() as RoomSnapshot;
          if (shouldAutoDeleteRoom(data)) {
            void pruneRoomIfNeeded(db, data.code);
            return null;
          }
          return {
            code: data.code,
            hostName: data.players?.[data.hostId]?.name || "Host",
            playerCount: getHumanCount(data.players),
            maxPlayers: data.maxPlayers ?? MAX_HUMAN_PLAYERS,
            requiresPassword: Boolean(data.requiresPassword),
            updatedAt: data.updatedAt,
          } as RoomDirectoryEntry;
        })
        .filter((entry): entry is RoomDirectoryEntry => Boolean(entry));
      onData(payload);
    },
    error: (error: FirestoreError) => {
      onError?.(error);
    },
  });

  return { unsubscribe };
};

export const leaveRoom = async (code: string, playerId: PlayerID) => {
  const db = await ensureDb();
  const roomRef = getRoomRef(db, code);
  await runTransaction(db, async (txn: Transaction) => {
    const snap = await txn.get(roomRef);
    if (!snap.exists()) return;
    const data = snap.data() as RoomSnapshot;
    const players: Record<PlayerID, RoomPlayer> = { ...(data.players || {}) };
    delete players[playerId];

    if (Object.keys(players).length === 0) {
      txn.delete(roomRef);
      return;
    }

    const updatePayload: DocumentData = {
      updatedAt: serverTimestamp(),
    };

    updatePayload[`players.${playerId}`] = deleteField();

    if (data.hostId === playerId) {
      const nextHost = Object.keys(players)[0];
      if (nextHost) {
        updatePayload.hostId = nextHost;
      }
    }

    txn.update(roomRef, updatePayload);
  });
};

const maybeAutoRevealRound = async (db: Firestore, code: string) => {
  const roomRef = getRoomRef(db, code);
  await runTransaction(db, async (txn: Transaction) => {
    const snap = await txn.get(roomRef);
    if (!snap.exists()) {
      return;
    }
    const data = snap.data() as RoomSnapshot;
    const players: Record<PlayerID, RoomPlayer> = { ...(data.players || {}) };
    const includeBot = Boolean(data.includeBot);
    if (!hasMinimumParticipants(players, includeBot)) {
      return;
    }
    if (!areAllHumansReady(players)) {
      return;
    }

    const targetTotal = data.maxPlayers ?? MAX_HUMAN_PLAYERS;
    ensurePrimaryBotPresence(players, includeBot);
    if (includeBot) {
      ensureAutoBotsForRound(players, targetTotal);
    } else {
      removeAutoBots(players);
    }
    ensureBotSelections(players);

    const choices = buildChoicesFromPlayers(players);
    if (choices.length < 2) {
      return;
    }

    const evaluation = evaluateRound(choices);
    evaluation.deltas.forEach((delta) => {
      const participant = players[delta.id];
      if (participant) {
        participant.score = (participant.score || 0) + delta.delta;
      }
    });

    Object.values(players).forEach((player) => {
      player.selection = null;
    });

    const latestResult = buildNarrative(
      data.roundNumber,
      evaluation,
      players
    );

    txn.update(roomRef, {
      players,
      latestResult,
      roundNumber: data.roundNumber + 1,
      status: "lobby",
      updatedAt: serverTimestamp(),
    });
  });
};

export const setPlayerSelection = async (
  code: string,
  playerId: PlayerID,
  move: Move | null
) => {
  const db = await ensureDb();
  const roomRef = getRoomRef(db, code);
  await updateDoc(roomRef, {
    [`players.${playerId}.selection`]: move,
    updatedAt: serverTimestamp(),
  });
  await maybeAutoRevealRound(db, code);
};

export const updatePlayerName = async (
  code: string,
  playerId: PlayerID,
  name: string
) => {
  const db = await ensureDb();
  const roomRef = getRoomRef(db, code);
  await updateDoc(roomRef, {
    [`players.${playerId}.name`]: normalizeName(name),
    updatedAt: serverTimestamp(),
  });
};

export const toggleBotPresence = async (code: string, enabled: boolean) => {
  const db = await ensureDb();
  const roomRef = getRoomRef(db, code);
  await runTransaction(db, async (txn: Transaction) => {
    const snap = await txn.get(roomRef);
    if (!snap.exists()) return;
    const data = snap.data() as RoomSnapshot;
    const players: Record<PlayerID, RoomPlayer> = { ...(data.players || {}) };

    if (enabled) {
      players[BOT_ID] =
        players[BOT_ID] || {
          id: BOT_ID,
          name: BOT_NAME,
          score: 0,
          isBot: true,
          selection: null,
          joinedAt: Date.now(),
        };
    } else {
      if (players[BOT_ID]) {
        delete players[BOT_ID];
      }
      removeAutoBots(players);
    }

    txn.update(roomRef, {
      includeBot: enabled,
      players,
      updatedAt: serverTimestamp(),
    });
  });
};

export const revealRound = async (code: string, actorId: PlayerID) => {
  const db = await ensureDb();
  const roomRef = getRoomRef(db, code);
  await runTransaction(db, async (txn: Transaction) => {
    const snap = await txn.get(roomRef);
    if (!snap.exists()) {
      throw new Error("La sala no existe");
    }

    const data = snap.data() as RoomSnapshot;
    if (data.hostId !== actorId) {
      throw new Error("Solo la host puede revelar la ronda");
    }

    const players: Record<PlayerID, RoomPlayer> = { ...(data.players || {}) };
    const includeBot = Boolean(data.includeBot);
    if (!hasMinimumParticipants(players, includeBot)) {
      throw new Error("Se necesitan al menos dos personas listas para revelar si los bots están desactivados.");
    }
    if (!areAllHumansReady(players)) {
      throw new Error("Aún faltan jugadas humanas para revelar la ronda.");
    }

    const targetTotal = data.maxPlayers ?? MAX_HUMAN_PLAYERS;
    ensurePrimaryBotPresence(players, includeBot);
    if (includeBot) {
      ensureAutoBotsForRound(players, targetTotal);
    } else {
      removeAutoBots(players);
    }
    ensureBotSelections(players);

    const choices: Choice[] = buildChoicesFromPlayers(players);

    if (choices.length < 2) {
      throw new Error("Se necesitan al menos dos elecciones para jugar.");
    }

    const evaluation = evaluateRound(choices);

    evaluation.deltas.forEach((delta) => {
      const player = players[delta.id];
      if (player) {
        player.score = (player.score || 0) + delta.delta;
      }
    });

    Object.values(players).forEach((player) => {
      player.selection = null;
    });

    const latestResult = buildNarrative(data.roundNumber, evaluation, players);

    txn.update(roomRef, {
      players,
      latestResult,
      roundNumber: data.roundNumber + 1,
      status: "lobby",
      updatedAt: serverTimestamp(),
    });
  });
};
