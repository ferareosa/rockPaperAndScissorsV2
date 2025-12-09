import type { Move } from "./Move";
import type { PlayerID } from "./PlayerData";

//Tupla con el id del jugador y la jugada elegida
export type Choice = { id: PlayerID; move: Move };