import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
    ButtonEl,
    HandEl,
    LoadingEl,
    ResultEl,
    ScoreEl,
    TextStyle,
} from "../elements";
import { MOVES_ORDER } from "../../controllers/Game";
import type {
    Move,
    PlayerData,
    PlayerID,
    RoomDirectoryEntry,
    RoundResult,
    RoomSnapshot,
} from "../../types";
import {
    createRoom,
    joinRoom,
    leaveRoom,
    revealRound,
    setPlayerSelection,
    subscribeToLobbyRooms,
    subscribeToRoom,
    toggleBotPresence,
    updatePlayerName,
    type RoomSubscription,
    type RoomDirectorySubscription,
} from "../../services/roomService";

const SESSION_KEY = "rps:session";
const MEMBERSHIP_RECOVERY_WINDOW_MS = 4000;

type SessionState = {
    roomCode: string;
    playerId: PlayerID;
    playerName: string;
};

const randomAlias = () => `Player ${Math.floor(Math.random() * 900 + 100)}`;

const extractErrorDetails = (error: unknown) => {
    if (typeof error === "string") {
        return { message: error, code: null };
    }
    if (error instanceof Error) {
        const code = typeof (error as { code?: string }).code === "string" ? (error as { code?: string }).code : null;
        return { message: error.message, code };
    }
    const fallback = error ? String(error) : null;
    return { message: fallback, code: null };
};

const formatErrorMessage = (error: unknown, fallback: string) => {
    const { message, code } = extractErrorDetails(error);
    if (!message) {
        return code ? `${fallback} (${code})` : fallback;
    }
    return code ? `${message} (${code})` : message;
};

const reportError = (context: string, error: unknown, fallback: string) => {
    console.error(`[Sala] ${context}`, error);
    return formatErrorMessage(error, fallback);
};

const shouldShowJoinAlert = (message: string | null) => {
    if (!message) return false;
    const normalized = message.toLowerCase();
    return (
        normalized.includes("sala está llena") ||
        normalized.includes("contraseña incorrecta") ||
        normalized.includes("requiere contraseña")
    );
};

const buildJoinAlertContent = (message: string | null) => {
    if (!shouldShowJoinAlert(message)) {
        return null;
    }
    const normalized = message!.toLowerCase();
    if (normalized.includes("sala está llena")) {
        return {
            title: "La sala está llena",
            detail: "Todas las plazas están ocupadas. Pide que alguien salga o crea una nueva sala para continuar.",
        };
    }
    if (normalized.includes("contraseña incorrecta")) {
        return {
            title: "Contraseña incorrecta",
            detail: "Verifica el código secreto con la anfitriona antes de intentarlo de nuevo.",
        };
    }
    if (normalized.includes("requiere contraseña")) {
        return {
            title: "Esta sala requiere contraseña",
            detail: "Ingresa la contraseña correcta para acceder o pide a la anfitriona que te la comparta.",
        };
    }
    return {
        title: "No se pudo unir",
        detail: message ?? "Revisa el código e inténtalo nuevamente.",
    };
};

export function MainPage() {
    const [session, setSession] = useState<SessionState | null>(null);
    const [room, setRoom] = useState<RoomSnapshot | null>(null);
    const [roomCodeInput, setRoomCodeInput] = useState("");
    const [playerNameInput, setPlayerNameInput] = useState("");
    const [createPassword, setCreatePassword] = useState("");
    const [joinPassword, setJoinPassword] = useState("");
    const [visibleSelections, setVisibleSelections] = useState<Record<PlayerID, Move | null>>({});
    const selectionTimers = useRef<Record<PlayerID, number>>({});
    const previousSelections = useRef<Record<PlayerID, Move | null>>({});
    const subscriptionRef = useRef<RoomSubscription | null>(null);
    const directorySubscriptionRef = useRef<RoomDirectorySubscription | null>(null);
    const joinFormRef = useRef<HTMLFormElement | null>(null);
    const membershipGraceRef = useRef<number>(0);
    const [isHydrated, setIsHydrated] = useState(false);
    const [connectionState, setConnectionState] = useState<"idle" | "connecting" | "connected">("idle");
    const [connectionError, setConnectionError] = useState<string | null>(null);
    const [lobbyError, setLobbyError] = useState<string | null>(null);
    const [activeRooms, setActiveRooms] = useState<RoomDirectoryEntry[]>([]);
    const [statusMessage, setStatusMessage] = useState<string | null>(null);
    const [roundResult, setRoundResult] = useState<RoundResult | null>(null);
    const [lastResultRound, setLastResultRound] = useState<number | null>(null);
    const [isResultModalOpen, setResultModalOpen] = useState(false);
    const [isSubmittingRoom, setIsSubmittingRoom] = useState(false);
    const [isRevealing, setIsRevealing] = useState(false);
    const [isTogglingBots, setIsTogglingBots] = useState(false);
    const [joinAlert, setJoinAlert] = useState<string | null>(null);

    const persistSession = (value: SessionState | null) => {
        if (typeof window === "undefined") return;
        if (value) {
            window.localStorage.setItem(SESSION_KEY, JSON.stringify(value));
        } else {
            window.localStorage.removeItem(SESSION_KEY);
        }
    };

    const clearSelectionTimer = (playerId: PlayerID) => {
        const timerId = selectionTimers.current[playerId];
        if (timerId) {
            clearTimeout(timerId);
            delete selectionTimers.current[playerId];
        }
    };

    const clearAllSelectionTimers = () => {
        Object.values(selectionTimers.current).forEach((timerId) => clearTimeout(timerId));
        selectionTimers.current = {};
    };

    const flashSelection = (playerId: PlayerID, move: Move) => {
        if (typeof window === "undefined") return;
        setVisibleSelections((prev) => ({ ...prev, [playerId]: move }));
        clearSelectionTimer(playerId);
        const timeoutId = window.setTimeout(() => {
            setVisibleSelections((prev) => ({ ...prev, [playerId]: null }));
            delete selectionTimers.current[playerId];
        }, 1200);
        selectionTimers.current[playerId] = timeoutId;
    };

    const resetLocalSession = (message?: string) => {
        subscriptionRef.current?.unsubscribe();
        subscriptionRef.current = null;
        setRoom(null);
        setSession(null);
        setRoundResult(null);
        setLastResultRound(null);
        setResultModalOpen(false);
        setVisibleSelections({});
        previousSelections.current = {};
        clearAllSelectionTimers();
        persistSession(null);
        if (message) {
            console.warn(`[Sala] Sesión reiniciada: ${message}`);
            setStatusMessage(message);
        }
    };

    const scrollToJoinForm = () => {
        if (joinFormRef.current) {
            joinFormRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
        }
    };

    useEffect(() => {
        if (typeof window === "undefined") return;
        try {
            const saved = window.localStorage.getItem(SESSION_KEY);
            if (saved) {
                const parsed = JSON.parse(saved) as SessionState;
                setSession(parsed);
                setRoomCodeInput(parsed.roomCode);
                setPlayerNameInput(parsed.playerName);
            }
        } catch (error) {
            console.warn("No se pudo recuperar la sesión", error);
        } finally {
            setIsHydrated(true);
        }
    }, []);

    useEffect(() => {
        let cancelled = false;
        subscribeToLobbyRooms(
            (rooms) => {
                if (cancelled) return;
                setActiveRooms(rooms);
            },
            (error) => {
                if (cancelled) return;
                setLobbyError(reportError("Error suscripción lobby", error, "No se pudo listar las salas"));
            }
        )
            .then((subscription) => {
                if (cancelled) {
                    subscription.unsubscribe();
                    return;
                }
                directorySubscriptionRef.current = subscription;
            })
            .catch((error) => {
                if (cancelled) return;
                setLobbyError(reportError("Fallo inicializando lobby", error, "No se pudo listar las salas"));
            });

        return () => {
            cancelled = true;
            directorySubscriptionRef.current?.unsubscribe();
            directorySubscriptionRef.current = null;
        };
    }, []);

    useEffect(() => {
        if (!session) {
            setRoom(null);
            setConnectionState("idle");
            membershipGraceRef.current = 0;
            return;
        }

        let cancelled = false;
        setConnectionState("connecting");
        setConnectionError(null);
        membershipGraceRef.current = Date.now();

        subscribeToRoom(
            session.roomCode,
            (snapshot) => {
                if (cancelled) return;
                if (!snapshot) {
                    console.warn(`[Sala] Snapshot vacío para ${session.roomCode}`);
                    resetLocalSession("La sala ya no existe.");
                    setConnectionState("idle");
                    return;
                }

                const playerStillInside = Boolean(snapshot.players?.[session.playerId]);
                if (!playerStillInside) {
                    const stillWithinGrace =
                        membershipGraceRef.current > 0 &&
                        Date.now() - membershipGraceRef.current < MEMBERSHIP_RECOVERY_WINDOW_MS;
                    if (stillWithinGrace) {
                        console.info(
                            `[Sala] Esperando a que Firebase confirme tu entrada (${session.playerId}).`
                        );
                        return;
                    }
                    console.warn(
                        `[Sala] El jugador ${session.playerId} ya no figura en la sala ${session.roomCode}`
                    );
                    resetLocalSession("Saliste de la sala.");
                    setConnectionState("idle");
                    return;
                }

                setRoom(snapshot);
                setConnectionState("connected");
            },
            (error) => {
                if (cancelled) return;
                setConnectionError(reportError("Error suscripción sala", error, "Sin conexión con la sala"));
            }
        )
            .then((subscription) => {
                if (cancelled) {
                    subscription.unsubscribe();
                    return;
                }
                subscriptionRef.current = subscription;
            })
            .catch((error) => {
                if (cancelled) return;
                setConnectionError(reportError("Fallo inicializando sala", error, "No se pudo conectar a la sala"));
                setConnectionState("idle");
            });

        return () => {
            cancelled = true;
            subscriptionRef.current?.unsubscribe();
            subscriptionRef.current = null;
        };
    }, [session?.roomCode, session?.playerId]);

    useEffect(() => {
        if (!room) return;

        const nextIds = new Set(Object.keys(room.players || {}));
        Object.values(room.players || {}).forEach((player) => {
            const previousMove = previousSelections.current[player.id];
            const currentMove = player.selection ?? null;
            if (currentMove && currentMove !== previousMove) {
                flashSelection(player.id, currentMove);
            }
            previousSelections.current[player.id] = currentMove;
            if (!currentMove) {
                setVisibleSelections((prev) => ({ ...prev, [player.id]: null }));
            }
        });

        Object.keys(previousSelections.current).forEach((playerId) => {
            if (!nextIds.has(playerId)) {
                delete previousSelections.current[playerId];
                clearSelectionTimer(playerId as PlayerID);
                setVisibleSelections((prev) => {
                    const { [playerId]: _removed, ...rest } = prev;
                    return rest;
                });
            }
        });
    }, [room]);

    useEffect(() => {
        return () => {
            clearAllSelectionTimers();
        };
    }, []);

    useEffect(() => {
        if (!room?.latestResult) return;
        if (room.latestResult.round === lastResultRound) return;
        setRoundResult(room.latestResult);
        setLastResultRound(room.latestResult.round);
        setResultModalOpen(true);
    }, [room?.latestResult, lastResultRound]);

    const players = useMemo<PlayerData[]>(() => {
        if (!room) return [];
        return Object.values(room.players || {}).sort((a, b) => a.joinedAt - b.joinedAt);
    }, [room]);

    const selfPlayer = session && room ? room.players?.[session.playerId] : null;
    const isHost = Boolean(room && session && room.hostId === session.playerId);
    const humanPlayers = players.filter((player) => !player.isBot);
    const allHumansReady = humanPlayers.length > 0 && humanPlayers.every((player) => Boolean(player.selection));
    const canRevealRound = Boolean(room && isHost && humanPlayers.length >= 2 && allHumansReady);
    const activeIds = players.map((player) => player.id);

    const handleCreateRoom = async (event?: FormEvent<HTMLFormElement>) => {
        event?.preventDefault();
        const name = playerNameInput.trim() || randomAlias();
        const password = createPassword.trim();
        setIsSubmittingRoom(true);
        setConnectionError(null);
        try {
            const { code, playerId } = await createRoom(name, password || undefined);
            const nextSession: SessionState = { roomCode: code, playerId, playerName: name };
            setSession(nextSession);
            persistSession(nextSession);
            setRoomCodeInput(code);
            setCreatePassword("");
            setJoinPassword("");
            setStatusMessage(`Sala ${code} creada. Comparte el código.`);
        } catch (error) {
            setConnectionError(reportError("Error creando sala", error, "No se pudo crear la sala."));
        } finally {
            setIsSubmittingRoom(false);
        }
    };

    const handleJoinRoom = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const code = roomCodeInput.trim().toUpperCase();
        const name = playerNameInput.trim() || randomAlias();
        const password = joinPassword.trim();
        if (!code) {
            setConnectionError("Necesitas un código válido.");
            return;
        }
        setIsSubmittingRoom(true);
        setConnectionError(null);
        try {
            const { playerId } = await joinRoom(code, name, password || undefined);
            const nextSession: SessionState = { roomCode: code, playerId, playerName: name };
            setSession(nextSession);
            persistSession(nextSession);
            setJoinPassword("");
            setStatusMessage(`Te uniste a ${code}.`);
            setJoinAlert(null);
        } catch (error) {
            const friendlyMessage = reportError("Error uniéndose a sala", error, "No se pudo unir a la sala.");
            setConnectionError(friendlyMessage);
            if (shouldShowJoinAlert(friendlyMessage)) {
                setJoinAlert(friendlyMessage);
            } else {
                setJoinAlert(null);
            }
        } finally {
            setIsSubmittingRoom(false);
        }
    };

    const handleSelectRoomFromDirectory = (entry: RoomDirectoryEntry) => {
        setRoomCodeInput(entry.code);
        setConnectionError(null);
        if (!entry.requiresPassword) {
            setJoinPassword("");
        }
        scrollToJoinForm();
    };

    const handleLeaveRoom = async () => {
        if (!session) return;
        try {
            await leaveRoom(session.roomCode, session.playerId);
        } catch (error) {
            console.warn("No se pudo salir limpiamente", error);
        } finally {
            resetLocalSession("Abandonaste la sala.");
        }
    };

    const handlePlayerMove = async (move: Move) => {
        if (!room || !session) return;
        try {
            await setPlayerSelection(room.code, session.playerId, move);
            flashSelection(session.playerId, move);
            setStatusMessage(null);
        } catch (error) {
            setStatusMessage(reportError("Error enviando jugada", error, "No se pudo registrar tu jugada"));
        }
    };

    const handleRevealRound = async () => {
        if (!room || !session || !isHost) return;
        if (!canRevealRound) {
            setStatusMessage("Aún falta que todas las jugadoras humanas elijan.");
            return;
        }
        setIsRevealing(true);
        try {
            await revealRound(room.code, session.playerId);
            setStatusMessage(null);
        } catch (error) {
            setStatusMessage(reportError("Error revelando ronda", error, "No se pudo revelar la ronda"));
        } finally {
            setIsRevealing(false);
        }
    };

    const handleToggleBots = async () => {
        if (!room || !session || !isHost) return;
        setIsTogglingBots(true);
        try {
            await toggleBotPresence(room.code, !room.includeBot);
            setStatusMessage(null);
        } catch (error) {
            setStatusMessage(reportError("Error cambiando bots", error, "No se pudo actualizar el estado de los bots"));
        } finally {
            setIsTogglingBots(false);
        }
    };

    const handleRenamePlayer = async (id: PlayerID, nextName: string) => {
        if (!room || !session) return;
        const trimmed = nextName.trim();
        if (!trimmed) return;
        if (!isHost && id !== session.playerId) return;
        try {
            await updatePlayerName(room.code, id, trimmed);
            if (id === session.playerId) {
                const updated = { ...session, playerName: trimmed };
                setSession(updated);
                persistSession(updated);
                setPlayerNameInput(trimmed);
            }
        } catch (error) {
            setStatusMessage(reportError("Error cambiando nombre", error, "No se pudo actualizar el nombre"));
        }
    };

    const handleRemovePlayer = async (id: PlayerID) => {
        if (!room || !session || !isHost || id === session.playerId) return;
        try {
            await leaveRoom(room.code, id);
        } catch (error) {
            setStatusMessage(reportError("Error expulsando jugadora", error, "No se pudo expulsar a la jugadora"));
        }
    };

    const closeResultModal = () => {
        setResultModalOpen(false);
    };

    const renderConnectionPanel = () => (
        <section className="rounded-[2.5rem] border border-white/15 bg-slate-900/80 p-8 text-white shadow-2xl shadow-indigo-900/30">
            <p className="text-xs uppercase tracking-[0.5em] text-white/60">Multijugador online</p>
            <h1
                className="mt-2 text-3xl uppercase leading-tight text-white sm:text-4xl lg:text-5xl"
                style={{ fontFamily: "'Odibee Sans', cursive" }}
            >
                Crea tu arena privada
            </h1>
            <p className="mt-3 max-w-3xl text-base text-white/80 sm:text-lg">
                Diseñamos el modo realtime para que la primera experiencia sea crear una sala cerrada de máximo cuatro
                personas, elegir un código y coordinarse sin perderse ninguna jugada.
            </p>

    <div className="mt-6 space-y-2">
                <label className="flex flex-col gap-2 text-sm uppercase tracking-[0.3em] text-white/50">
                    Tu alias principal
                    <input
                        type="text"
                        value={playerNameInput}
                        onChange={(event) => setPlayerNameInput(event.target.value)}
                        className="rounded-[2.5rem] border border-white/20 bg-white/10 px-6 py-3 text-lg uppercase tracking-[0.2em] text-white placeholder:text-white/30 shadow-inner focus:border-fuchsia-400 focus:ring-2 focus:ring-fuchsia-500/30 focus:outline-none"
                        placeholder="Player 108"
                    />
                </label>
                <p className="text-xs text-white/60">
                    Usaremos este mismo nombre al crear una sala o al sumarte a una existente.
                </p>
            </div>

            <div className="mt-8">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                        <p className="text-xs uppercase tracking-[0.4em] text-white/60">Salas activas</p>
                        <TextStyle className="text-2xl">Explora arenas disponibles</TextStyle>
                    </div>
                    <span className="text-xs uppercase tracking-[0.3em] text-white/50">
                        Datos en vivo desde Firebase
                    </span>
                </div>
                <div className="mt-4 rounded-3xl border border-white/10 bg-white/5 p-4">
                    {activeRooms.length === 0 ? (
                        <p className="text-sm text-white/70">
                            Aún no hay salas abiertas. Crea la primera y comparte el código.
                        </p>
                    ) : (
                        <ul className="grid gap-4 md:grid-cols-2">
                            {activeRooms.map((entry) => {
                                const isFull = entry.playerCount >= entry.maxPlayers;
                                return (
                                    <li
                                        key={entry.code}
                                        className="rounded-2xl border border-white/15 bg-slate-950/50 p-4 shadow-inner shadow-black/20"
                                    >
                                        <div className="flex items-start justify-between gap-4">
                                            <div>
                                                <p className="text-xs uppercase tracking-[0.35em] text-white/50">Sala</p>
                                                <p className="text-2xl font-semibold tracking-widest">{entry.code}</p>
                                                <p className="text-xs text-white/60">Host: {entry.hostName}</p>
                                            </div>
                                            <div className="text-right text-sm text-white/70">
                                                <p>
                                                    {entry.playerCount}/{entry.maxPlayers} personas
                                                </p>
                                                <p>{entry.requiresPassword ? "🔒 protegida" : "Abierta"}</p>
                                            </div>
                                        </div>
                                        <ButtonEl
                                            label="Usar este código"
                                            type="button"
                                            variant={entry.requiresPassword ? "outline" : "solid"}
                                            disabled={isFull || isSubmittingRoom}
                                            onClick={() => handleSelectRoomFromDirectory(entry)}
                                            className="mt-4 w-full"
                                        />
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                    {lobbyError && (
                        <p className="mt-3 text-sm text-amber-300">{lobbyError}</p>
                    )}
                </div>
            </div>

            <div className="mt-8 grid gap-6 lg:grid-cols-2">
                <form onSubmit={handleCreateRoom} className="rounded-3xl border border-white/15 bg-white/5 p-5">
                    <p className="text-sm uppercase tracking-[0.35em] text-white/60">Nueva sala segura</p>
                    <TextStyle className="text-2xl mt-1">Máximo 4 personas</TextStyle>
                    <p className="mt-2 text-sm text-white/70">
                        Protege tu arena con una contraseña opcional. Comparte el código solo con quienes quieras dentro.
                    </p>
                    <label className="mt-4 flex flex-col gap-2 text-xs uppercase tracking-[0.3em] text-white/50">
                        Contraseña (opcional)
                        <input
                            type="password"
                            value={createPassword}
                            onChange={(event) => setCreatePassword(event.target.value)}
                            placeholder="••••"
                            className="rounded-[1.8rem] border border-white/20 bg-white/10 px-4 py-2 text-base text-white placeholder:text-white/30 focus:border-fuchsia-400 focus:outline-none"
                        />
                    </label>
                    <ButtonEl
                        label="Crear sala"
                        type="submit"
                        disabled={isSubmittingRoom}
                        className="mt-5 w-full"
                    />
                </form>

                <form ref={joinFormRef} onSubmit={handleJoinRoom} className="rounded-3xl border border-white/15 bg-white/5 p-5">
                    <p className="text-sm uppercase tracking-[0.35em] text-white/60">Conectarme</p>
                    <TextStyle className="text-2xl mt-1">Tengo un código</TextStyle>
                    <label className="mt-4 flex flex-col gap-2 text-xs uppercase tracking-[0.3em] text-white/50">
                        Código de sala
                        <input
                            type="text"
                            value={roomCodeInput}
                            onChange={(event) => setRoomCodeInput(event.target.value.toUpperCase())}
                            maxLength={6}
                            placeholder="ABCD"
                            className="rounded-[1.8rem] border border-white/20 bg-white/10 px-4 py-2 text-base uppercase tracking-[0.4em] text-white placeholder:text-white/30 focus:border-fuchsia-400 focus:outline-none"
                        />
                    </label>
                    <label className="mt-4 flex flex-col gap-2 text-xs uppercase tracking-[0.3em] text-white/50">
                        Contraseña (si aplica)
                        <input
                            type="password"
                            value={joinPassword}
                            onChange={(event) => setJoinPassword(event.target.value)}
                            placeholder="••••"
                            className="rounded-[1.8rem] border border-white/20 bg-white/10 px-4 py-2 text-base text-white placeholder:text-white/30 focus:border-fuchsia-400 focus:outline-none"
                        />
                    </label>
                    <ButtonEl
                        label="Conectarme"
                        type="submit"
                        variant="outline"
                        disabled={isSubmittingRoom}
                        className="mt-5 w-full"
                    />
                </form>
            </div>

            {connectionError && (
                <p className="mt-5 text-sm text-amber-300">{connectionError}</p>
            )}
        </section>
    );

    const renderRoomExperience = () => (
        <div className="space-y-8">
            <section className="rounded-[2.5rem] border border-white/15 bg-gradient-to-br from-slate-900 via-indigo-950 to-slate-900/80 p-8 text-white shadow-2xl shadow-indigo-900/50">
                <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                    <div>
                        <p className="text-xs uppercase tracking-[0.5em] text-white/60">Sala</p>
                        <TextStyle className="text-4xl">{room?.code}</TextStyle>
                        <p className="text-sm text-white/70">Comparte este código con tus amistades.</p>
                    </div>
                    <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
                        <ButtonEl
                            label="Salir de la sala"
                            onClick={handleLeaveRoom}
                            variant="outline"
                            className="w-full sm:w-auto"
                        />
                    </div>
                </div>
                <div className="mt-6 grid gap-4 sm:grid-cols-3">
                    <InfoTile label="Host">{isHost ? "Tú" : room?.players?.[room?.hostId]?.name}</InfoTile>
                    <InfoTile label="Ronda">{room?.roundNumber ?? 1}</InfoTile>
                    <InfoTile label="Capacidad">
                        {humanPlayers.length}/{room?.maxPlayers ?? 4} personas
                    </InfoTile>
                </div>
                {isHost && (
                    <div className="mt-4 flex flex-col gap-3 rounded-2xl border border-white/10 bg-white/5 p-4 sm:flex-row sm:items-center sm:justify-between">
                        <div>
                            <p className="text-xs uppercase tracking-[0.4em] text-white/50">Bots automáticos</p>
                            <p className="text-sm text-white/70">
                                {room?.includeBot
                                    ? "La CPU puede participar cada ronda."
                                    : "Solo participarán personas humanas."}
                            </p>
                        </div>
                        <ButtonEl
                            label={room?.includeBot ? "Desactivar bots" : "Activar bots"}
                            onClick={handleToggleBots}
                            disabled={isTogglingBots}
                            variant={room?.includeBot ? "outline" : "solid"}
                            className="w-full sm:w-auto"
                        />
                    </div>
                )}
                {(statusMessage || connectionError) && (
                    <p className="mt-4 text-sm text-amber-300">
                        {statusMessage || connectionError}
                    </p>
                )}
            </section>

            <div className="grid gap-6 lg:grid-cols-[1.2fr,0.8fr]">
                <section className="rounded-[2rem] border border-white/10 bg-white/5 p-6 text-white shadow-xl shadow-black/40">
                    <header className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
                        <div>
                            <p className="text-xs uppercase tracking-[0.4em] text-white/60">Tablero de jugadas</p>
                            <TextStyle className="text-3xl">
                                {humanPlayers.length}/{room?.maxPlayers ?? 4} humanas activas
                            </TextStyle>
                        </div>
                        <ButtonEl
                            label="Revelar ronda"
                            onClick={handleRevealRound}
                            disabled={!canRevealRound || isRevealing}
                            className="w-full md:w-auto"
                        />
                    </header>

                    {isHost && !allHumansReady && (
                        <p className="mt-3 text-sm text-amber-200">
                            Espera a que todas las personas humanas elijan su jugada.
                        </p>
                    )}

                    <div className="mt-6 space-y-4">
                        {players.map((player) => {
                            const isSelf = player.id === session?.playerId;
                            return (
                                <div
                                    key={player.id}
                                    className="rounded-3xl border border-white/15 bg-slate-950/40 px-5 py-4"
                                >
                                    <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
                                        <div>
                                            <p className="text-lg font-semibold text-white sm:text-xl">
                                                {player.name}
                                                {player.isBot && <span className="text-xs text-white/50"> · CPU</span>}
                                            </p>
                                            <p className="text-xs uppercase tracking-[0.35em] text-white/50">
                                                {isSelf ? "Tú" : player.isBot ? "Automático" : "Humana"}
                                            </p>
                                        </div>
                                        {!player.isBot && (
                                            <span className="text-base font-bold uppercase tracking-[0.2em] text-white">
                                                {player.selection ? "Listo" : "Pendiente"}
                                            </span>
                                        )}
                                    </div>
                                    <div className="mt-4 flex flex-wrap justify-center gap-3 sm:justify-start">
                                        {MOVES_ORDER.map((move) => (
                                            <HandEl
                                                key={`${player.id}-${move}`}
                                                type={move}
                                                selected={visibleSelections[player.id] === move}
                                                disabled={!isSelf || player.isBot}
                                                onSelect={() => handlePlayerMove(move)}
                                            />
                                        ))}
                                        {player.isBot && (
                                            <span className="rounded-2xl border border-dashed border-white/30 px-4 py-2 text-xs uppercase tracking-[0.4em] text-white/60">
                                                Movimiento secreto
                                            </span>
                                        )}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </section>

                <div className="space-y-6">
                    <ResultEl result={roundResult} />
                    <ScoreEl
                        players={players}
                        activeIds={activeIds}
                        selfId={session?.playerId}
                        onRemove={isHost ? handleRemovePlayer : undefined}
                        onRename={(id, name) => handleRenamePlayer(id, name)}
                    />
                </div>
            </div>
        </div>
    );

    if (!isHydrated) {
        return (
            <main className="min-h-screen bg-gradient-to-b from-slate-950 via-indigo-950 to-slate-900 py-10 text-white">
                <div className="flex min-h-[60vh] items-center justify-center">
                    <LoadingEl message="Acomodando la arena" />
                </div>
            </main>
        );
    }

    const showRoom = session && connectionState === "connected" && room;
    const joinAlertContent = buildJoinAlertContent(joinAlert);

    return (
        <main className="min-h-screen bg-gradient-to-b from-slate-950 via-indigo-950 to-slate-900 py-10 text-white">
            <div className="mx-auto max-w-6xl px-4 md:px-8 space-y-8">
                {!session && renderConnectionPanel()}
                {session && !room && (
                    <div className="rounded-[2.5rem] border border-white/10 bg-slate-900/70 p-10 text-center">
                        <LoadingEl
                            message={
                                connectionState === "connecting"
                                    ? "Conectando a la sala en Firebase"
                                    : "Recuperando estado"
                            }
                        />
                    </div>
                )}
                {showRoom && renderRoomExperience()}
            </div>

            {isResultModalOpen && roundResult && (
                <div
                    className="fixed inset-0 z-50 flex min-h-screen items-center justify-center bg-black/80 px-4 py-8 backdrop-blur"
                    role="dialog"
                    aria-modal="true"
                >
                    <div className="flex w-full max-w-4xl flex-col gap-4 rounded-[2.5rem] border border-white/15 bg-slate-950/95 p-6 text-white shadow-[0_20px_80px_rgba(8,0,40,0.8)]">
                        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                            <div>
                                <p className="text-3xl uppercase tracking-[0.6em] text-white/60">Resultado inmediato</p>
                            </div>
                            <ButtonEl label="Cerrar" onClick={closeResultModal} variant="outline" size="sm" />
                        </div>
                        <div className="max-h-[70vh] overflow-y-auto pr-1">
                            <ResultEl result={roundResult} />
                        </div>
                    </div>
                </div>
            )}

            {joinAlertContent && (
                <div className="fixed inset-0 z-50 flex min-h-screen items-center justify-center bg-black/85 px-4 py-10">
                    <div className="w-full max-w-3xl rounded-[3rem] border border-amber-400/60 bg-gradient-to-b from-amber-900 via-amber-950 to-black/70 p-8 text-white shadow-[0_30px_120px_rgba(255,185,100,0.35)]">
                        <p className="text-xs uppercase tracking-[0.6em] text-amber-200/80">Aviso de acceso</p>
                        <h2 className="mt-3 text-4xl font-semibold text-amber-100">{joinAlertContent.title}</h2>
                        <p className="mt-3 text-lg text-amber-50/90">{joinAlertContent.detail}</p>
                        {joinAlert && (
                            <p className="mt-2 text-sm text-amber-100/80">Detalles técnicos: {joinAlert}</p>
                        )}
                        <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-end">
                            <ButtonEl
                                label="Volver"
                                variant="outline"
                                onClick={() => setJoinAlert(null)}
                                className="w-full sm:w-auto"
                            />
                        </div>
                    </div>
                </div>
            )}
        </main>
    );
}

const InfoTile = ({ label, children }: { label: string; children: React.ReactNode }) => (
    <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
        <p className="text-xs uppercase tracking-[0.4em] text-white/50">{label}</p>
        <p className="mt-1 text-xl font-semibold text-white">{children}</p>
    </div>
);