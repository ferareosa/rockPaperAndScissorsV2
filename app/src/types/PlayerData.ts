import type { Move } from "./Move";

export type PlayerID = string;

export type PlayerData = {
	id: PlayerID;
	name: string;
	score: number;
	isBot?: boolean;
	selection?: Move | null;
};