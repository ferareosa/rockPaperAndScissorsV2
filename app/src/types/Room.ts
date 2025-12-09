import type { PlayerData, PlayerID } from "./PlayerData";
import type { RoundResult } from "./RoundResult";

export type RoomStatus = "lobby" | "ready" | "in-round";

export type RoomPlayer = PlayerData & {
  selection: PlayerData["selection"];
  joinedAt: number;
};

export type RoomSnapshot = {
  code: string;
  hostId: PlayerID;
  includeBot: boolean;
  roundNumber: number;
  status: RoomStatus;
  latestResult: RoundResult | null;
  players: Record<PlayerID, RoomPlayer>;
  maxPlayers: number;
  requiresPassword: boolean;
  passwordHash?: string | null;
  createdAt?: unknown;
  updatedAt?: unknown;
};

export type RoomDirectoryEntry = {
  code: string;
  hostName: string;
  playerCount: number;
  maxPlayers: number;
  requiresPassword: boolean;
  updatedAt?: unknown;
};
