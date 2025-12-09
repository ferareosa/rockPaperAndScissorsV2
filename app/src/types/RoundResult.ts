import type { Move } from "./Move";
import type { PlayerID } from "./PlayerData";

export type RoundBreakdown = {
  id: PlayerID;
  name: string;
  move: Move;
  delta: number;
};

export type RoundResult = {
  round: number;
  headline: string;
  flavor: string;
  breakdown: RoundBreakdown[];
};
