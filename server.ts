import express from "express";
import http from "http";
import { WebSocketServer, WebSocket } from "ws";
import path from "path";
import fs from "fs";
import { networkInterfaces } from "os";
import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify as verifySignature } from "crypto";
import { createServer as createViteServer } from "vite";
import { CHARACTERS as DEFAULT_CHARACTERS } from "./src/data/characters";
import { firstSlotForTurn, isValidMatchTeam, submitTurnActions } from "./src/lib/matchProtocol";
import { getInactiveMatchSlot, MATCH_INACTIVITY_TIMEOUT_MS } from "./src/lib/matchInactivity";
import { isVillageId } from "./src/lib/villages";
import {
  evaluateAuthoritativeQuestGoal,
  resolveQuestRequiredRank,
  sanitizeQuestBattleStats,
} from "./src/lib/questProgress";
import {
  calculateRecurringPoints,
  getCurrentRecurringQuests,
  getDefaultRecurringQuestSettings,
  getRecurringChestClaimId,
  getRecurringChestTiers,
  isValidRecurringQuestSettings,
  isValidRecurringQuestRewards,
  isRecurringChestUnlocked,
} from "./src/lib/recurringQuests";
import {
  grantQuestMaintenanceRewards,
  reconcileQuestMaintenanceProfile,
  type QuestDefinition,
} from "./src/lib/questMaintenance";
import {
  chooseUchihaEventReward,
  updateTrackedEventProgress,
  UCHIHA_EVENT,
  UCHIHA_EVENT_ID,
  withUchihaEvent,
  type TrackedEventProgress,
} from "./src/lib/uchihaEvent";
import { buildDefaultCards } from "./src/lib/cardStorage";
import { DEFAULT_SHOP_TAB_ORDER, isValidShopTabOrder } from "./src/lib/shopTabOrder";
import { DEFAULT_SHOP_THEME, isShopThemeId } from "./src/lib/shopTheme";
import {
  CARD_ROULETTE_CHANCES,
  CARD_ROULETTE_COST,
  CARD_PACK_REWARD_MAX,
  cardPackRewardQuantity,
  drawCardRoulette,
  isValidCardRouletteChances,
  isValidCardRouletteCost,
  redeemCardPackRewards,
} from "./src/lib/cardRoulette";
import {
  addSkinFragments,
  grantBattleSkinFragments,
  getSkinFragmentCatalog,
  rollSkinFragmentQuantity,
  SKIN_FRAGMENT_PACK_COST,
  SKIN_FRAGMENT_UNLOCK_TARGET,
} from "./src/lib/skinFragments";
import {
  appendRewardRouletteHistory,
  buildRewardRoulettePool,
  drawRewardRouletteSpin,
  REWARD_ROULETTE_COST,
  REWARD_ROULETTE_MAX_SPINS,
  type RewardRouletteDraw,
} from "./src/lib/rewardRoulette";
import { selectTutorialRewardCardIds } from "./src/lib/tutorialRewards";
import { DEFAULT_CUSTOM_BANNERS, type CustomBannerItem } from "./src/lib/bannerStorage";
import type { NinjaCard, NinjaEvent, Quest, QuestMaintenanceMail, QuestReward } from "./src/types";
import type { RecurringQuestSettings } from "./src/types";

const DATA_DIR = path.resolve(process.env.WHOOSH_DATA_DIR || path.join(process.cwd(), "src", "data"));
const USERS_FILE = path.join(DATA_DIR, "users.json");
const CHARACTERS_FILE = path.join(DATA_DIR, "custom_characters.json");

const QUESTS_FILE = path.join(DATA_DIR, "quests.json");
const RECURRING_QUEST_SETTINGS_FILE = path.join(DATA_DIR, "recurring_quest_settings.json");
const QUEST_REWARD_BASELINE_FILE = path.join(DATA_DIR, "quest_reward_baseline.json");
const RANKS_FILE = path.join(DATA_DIR, "ranks.json");
const SHOP_FILE = path.join(DATA_DIR, "shop.json");
const SHOP_TAB_ORDER_FILE = path.join(DATA_DIR, "shop_tab_order.json");
const SHOP_THEME_FILE = path.join(DATA_DIR, "shop_theme.json");
const EVENTS_FILE = path.join(DATA_DIR, "events.json");
const BANNERS_FILE = path.join(DATA_DIR, "banners.json");
const FRAMES_FILE = path.join(DATA_DIR, "frames.json");
const CARDS_FILE = path.join(DATA_DIR, "cards.json");
const CARD_PACKS_FILE = path.join(DATA_DIR, "card_packs.json");
const CARD_ROULETTE_SETTINGS_FILE = path.join(DATA_DIR, "card_roulette_settings.json");
const CARD_ROULETTE_COST_FILE = path.join(DATA_DIR, "card_roulette_cost.json");
const AI_SETTINGS_FILE = path.join(DATA_DIR, "ai_settings.json");
const MATCH_ROOMS_FILE = path.join(DATA_DIR, "match_rooms.json");
const ACCOUNT_SESSIONS_FILE = path.join(DATA_DIR, "account_sessions.json");
const ONLINE_BATTLE_HISTORY_FILE = path.join(DATA_DIR, "online_battle_history.json");
const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || (() => {
  try {
    const configPath = path.resolve(process.cwd(), "firebase-applet-config.json");
    const config = JSON.parse(fs.readFileSync(configPath, "utf-8")) as { projectId?: unknown };
    return typeof config.projectId === "string" ? config.projectId : "";
  } catch (error) {
    console.error("[AUTH] Não foi possível carregar o projeto Firebase:", error);
    return "";
  }
})();

type FirebaseJwk = { kid: string; kty: string; n: string; e: string };
type FirebaseIdClaims = {
  aud?: string;
  sub?: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
  iss?: string;
  exp?: number;
  iat?: number;
  auth_time?: number;
};

let firebaseJwksCache: { keys: FirebaseJwk[]; expiresAt: number } | null = null;

async function getFirebaseJwks(forceRefresh = false): Promise<FirebaseJwk[]> {
  if (!forceRefresh && firebaseJwksCache && firebaseJwksCache.expiresAt > Date.now()) {
    return firebaseJwksCache.keys;
  }

  const response = await fetch("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com");
  if (!response.ok) {
    throw new Error(`Firebase public key endpoint returned ${response.status}.`);
  }
  const result = await response.json() as { keys?: FirebaseJwk[] };
  if (!Array.isArray(result.keys) || result.keys.length === 0) {
    throw new Error("Firebase public key response is empty.");
  }
  const maxAge = Number(response.headers.get("Cache-Control")?.match(/max-age=(\d+)/i)?.[1] || 3600);
  firebaseJwksCache = { keys: result.keys, expiresAt: Date.now() + maxAge * 1000 };
  return result.keys;
}

async function verifyFirebaseIdToken(idToken: string): Promise<FirebaseIdClaims | null> {
  if (!FIREBASE_PROJECT_ID) {
    throw new Error("FIREBASE_PROJECT_ID não está configurado.");
  }
  if (idToken.length > 8192) return null;

  const parts = idToken.split(".");
  if (parts.length !== 3 || parts.some(part => !part)) return null;

  let header: { alg?: string; kid?: string };
  let claims: FirebaseIdClaims;
  try {
    header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf-8"));
    claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf-8"));
  } catch {
    return null;
  }
  if (header.alg !== "RS256" || !header.kid) return null;

  let keys = await getFirebaseJwks();
  let jwk = keys.find(key => key.kid === header.kid);
  if (!jwk) {
    keys = await getFirebaseJwks(true);
    jwk = keys.find(key => key.kid === header.kid);
  }
  if (!jwk || jwk.kty !== "RSA") return null;

  const validSignature = verifySignature(
    "RSA-SHA256",
    Buffer.from(`${parts[0]}.${parts[1]}`),
    createPublicKey({ key: jwk, format: "jwk" }),
    Buffer.from(parts[2], "base64url"),
  );
  if (!validSignature) return null;

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (
    claims.iss !== `https://securetoken.google.com/${FIREBASE_PROJECT_ID}` ||
    claims.aud !== FIREBASE_PROJECT_ID ||
    !claims.sub ||
    claims.sub.length > 128 ||
    !claims.email ||
    claims.email_verified !== true ||
    typeof claims.exp !== "number" ||
    claims.exp <= nowSeconds ||
    typeof claims.iat !== "number" ||
    claims.iat > nowSeconds + 60 ||
    typeof claims.auth_time !== "number" ||
    claims.auth_time > nowSeconds ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(claims.email)
  ) {
    return null;
  }
  return claims;
}

// Ensure data directory exists
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

// Helpers to read/write JSON files
function readJSON<T>(filePath: string, defaultValue: T): T {
  try {
    if (!fs.existsSync(filePath)) {
      fs.writeFileSync(filePath, JSON.stringify(defaultValue, null, 2));
      return defaultValue;
    }
    const data = fs.readFileSync(filePath, "utf-8");
    return JSON.parse(data) as T;
  } catch (error) {
    console.error(`Error reading file ${filePath}:`, error);
    return defaultValue;
  }
}

function writeJSON<T>(filePath: string, data: T): void {
  try {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
  } catch (error) {
    console.error(`Error writing file ${filePath}:`, error);
  }
}

function persistAccountUsers(users: unknown[]): boolean {
  try {
    fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2));
    return true;
  } catch (error) {
    console.error("Error writing account profiles:", error);
    return false;
  }
}

interface QuestRewardSnapshot {
  ryos: number;
  gems: number;
  items: string[];
}

function questRewardCurrencyTotals(rewards: QuestReward[], questId: string): Pick<QuestRewardSnapshot, 'ryos' | 'gems'> {
  const totals = { ryos: 0, gems: 0 };
  for (const reward of rewards) {
    if (reward.type !== 'ryos' && reward.type !== 'gems') continue;
    const amount = Number(reward.value);
    if (!Number.isSafeInteger(amount) || amount < 0 || !Number.isSafeInteger(totals[reward.type] + amount)) {
      throw new Error(`Recompensa inválida na missão ${questId}.`);
    }
    totals[reward.type] += amount;
  }
  return totals;
}

function addUniqueQuestReward(profile: Record<string, unknown>, field: string, value: string): boolean {
  const values = Array.isArray(profile[field])
    ? (profile[field] as unknown[]).filter((item): item is string => typeof item === 'string')
    : [];
  if (values.includes(value)) return false;
  profile[field] = [...values, value];
  return true;
}

function grantQuestRewards(
  profile: Record<string, unknown>,
  rewards: QuestReward[],
  snapshot: QuestRewardSnapshot,
): QuestReward[] {
  const granted: QuestReward[] = [];
  for (const reward of rewards) {
    if (!reward || typeof reward.value !== 'string') {
      throw new Error('A missão contém uma recompensa inválida.');
    }
    if (reward.type === 'ryos' || reward.type === 'gems') {
      const amount = Number(reward.value);
      if (!Number.isSafeInteger(amount) || amount < 0) {
        throw new Error(`Recompensa inválida para a missão: ${reward.type}.`);
      }
      if (amount === 0) continue;
      const current = Number(profile[reward.type]);
      const balance = Number.isSafeInteger(current) && current >= 0
        ? current
        : reward.type === 'ryos' ? 1500 : 120;
      if (!Number.isSafeInteger(balance + amount)) {
        throw new Error(`Saldo excede o limite seguro para a recompensa: ${reward.type}.`);
      }
      profile[reward.type] = balance + amount;
      snapshot[reward.type] += amount;
      granted.push(reward);
      continue;
    }

    const token = ['title', 'unlock_character', 'frame', 'banner', 'card', 'skill_skin'].includes(reward.type)
      ? `${reward.type}:${reward.value}`
      : null;
    if (!token) throw new Error(`Tipo de recompensa não suportado: ${reward.type}.`);
    if (snapshot.items.includes(token)) continue;

    let newlyGranted = false;
    if (reward.type === 'title') {
      newlyGranted = addUniqueQuestReward(profile, 'unlockedTitles', reward.value);
    } else if (reward.type === 'unlock_character') {
      newlyGranted = addUniqueQuestReward(profile, 'unlockedCharacterNames', reward.value);
    } else if (reward.type === 'frame') {
      newlyGranted = addUniqueQuestReward(profile, 'unlockedFrames', reward.value);
      if (newlyGranted && reward.imageUrl) {
        addUniqueQuestReward(profile, 'unlockedFrameUrls', reward.imageUrl);
        if (!profile.equippedFrameUrl) {
          profile.equippedFrame = reward.value;
          profile.equippedFrameUrl = reward.imageUrl;
        }
      }
    } else if (reward.type === 'banner') {
      newlyGranted = addUniqueQuestReward(profile, 'unlockedBanners', reward.value);
      if (newlyGranted && reward.imageUrl) {
        addUniqueQuestReward(profile, 'unlockedBannerUrls', reward.imageUrl);
        if (!profile.equippedBannerUrl) profile.equippedBannerUrl = reward.imageUrl;
      }
    } else if (reward.type === 'card') {
      newlyGranted = addUniqueQuestReward(profile, 'collectedCardIds', reward.value);
    } else if (reward.type === 'skill_skin') {
      newlyGranted = addUniqueQuestReward(profile, 'unlockedSkillSkins', reward.value);
    }
    snapshot.items.push(token);
    if (newlyGranted) granted.push(reward);
  }
  return granted;
}

function reconcileLegacyQuestRewards(
  previousQuests: QuestDefinition[],
  updatedQuests: QuestDefinition[],
): void {
  const users = readQuestMaintenanceAccounts();
  let changed = false;
  for (const profile of users) {
    changed = reconcileQuestMaintenanceProfile(
      profile,
      previousQuests,
      updatedQuests,
      () => randomBytes(16).toString("hex"),
    ) || changed;
  }
  if (changed && !persistAccountUsers(users)) {
    throw new Error("Não foi possível salvar as caixas de entrada de manutenção das contas.");
  }
}

function readQuestMaintenanceAccounts(): Array<Record<string, unknown>> {
  if (!fs.existsSync(USERS_FILE)) return [];
  const value = JSON.parse(fs.readFileSync(USERS_FILE, "utf-8")) as unknown;
  if (!Array.isArray(value) || value.some(user =>
    !user || typeof user !== "object" || typeof (user as Record<string, unknown>).username !== "string",
  )) {
    throw new Error("A lista de contas do servidor está inválida; nenhuma recompensa foi reconciliada.");
  }
  return value as Array<Record<string, unknown>>;
}

function loadQuestRewardBaseline(fallback: QuestDefinition[]): QuestDefinition[] {
  if (!fs.existsSync(QUEST_REWARD_BASELINE_FILE)) return fallback;
  const baseline = JSON.parse(fs.readFileSync(QUEST_REWARD_BASELINE_FILE, "utf-8")) as unknown;
  if (!Array.isArray(baseline)) throw new Error("O histórico base de recompensas de missões está inválido.");
  return baseline as QuestDefinition[];
}

function persistQuestRewardBaseline(quests: QuestDefinition[]): boolean {
  try {
    fs.writeFileSync(QUEST_REWARD_BASELINE_FILE, JSON.stringify(quests, null, 2));
    return true;
  } catch (error) {
    console.error("[QUESTS] Erro ao salvar histórico base de recompensas:", error);
    return false;
  }
}

function validQuestDefinitions(values: unknown[]): QuestDefinition[] {
  return values.filter((quest): quest is QuestDefinition =>
    !!quest && typeof quest === "object" && typeof (quest as QuestDefinition).id === "string" &&
    typeof (quest as QuestDefinition).title === "string" && Array.isArray((quest as QuestDefinition).rewards),
  );
}

function persistJsonFile<T>(filePath: string, data: T): boolean {
  try {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
    return true;
  } catch (error) {
    console.error(`Error writing file ${filePath}:`, error);
    return false;
  }
}

function isQuestMaintenanceReward(value: unknown): value is QuestReward {
  if (!value || typeof value !== "object") return false;
  const reward = value as Record<string, unknown>;
  if (!["title", "unlock_character", "frame", "banner", "card", "skill_skin", "card_pack", "ryos", "gems"].includes(String(reward.type)) ||
      typeof reward.value !== "string" || !reward.value.trim() || reward.value.length > 2048) return false;
  if (reward.type === "card_pack" && cardPackRewardQuantity(reward.value) === null) return false;
  if ((reward.type === "ryos" || reward.type === "gems") &&
      (!Number.isSafeInteger(Number(reward.value)) || Number(reward.value) <= 0)) return false;
  return reward.imageUrl === undefined || typeof reward.imageUrl === "string" && reward.imageUrl.length <= 2048;
}

async function startServer() {
  const app = express();
  const PORT = Number.parseInt(process.env.PORT || "3000", 10);
  if (!Number.isSafeInteger(PORT) || PORT < 1 || PORT > 65535) {
    throw new Error("PORT deve ser um inteiro entre 1 e 65535.");
  }

  app.use(["/api/match", "/api/matchmaking"], express.json({ limit: "512kb" }));
  app.use(express.json({ limit: "50mb" }));

  type AccountSession = {
    activeTokenHash: string;
    pendingTokenHashes: string[];
    lastActiveAt?: number;
  };
  const sessionBattleLeaseMs = 180_000;
  const accountSessions = Object.assign(
    Object.create(null) as Record<string, AccountSession>,
    readJSON<Record<string, AccountSession>>(ACCOUNT_SESSIONS_FILE, {})
  );
  const sessionTickets = new Map<string, { username: string; expiresAt: number }>();
  type OnlineBattleHistoryRecord = {
    roomId: string;
    players: [{ username: string; name: string }, { username: string; name: string }];
    winnerUsername: string;
    finishedAt: string;
    reason: 'battle' | 'manual' | 'disconnect' | 'timeout' | 'inactivity';
  };
  const onlineBattleHistory = new Map(
    Object.entries(readJSON<Record<string, OnlineBattleHistoryRecord>>(ONLINE_BATTLE_HISTORY_FILE, {}))
  );
  const saveOnlineBattleHistory = () => {
    try {
      fs.writeFileSync(ONLINE_BATTLE_HISTORY_FILE, JSON.stringify(Object.fromEntries(onlineBattleHistory), null, 2));
      return true;
    } catch (error) {
      console.error("[MATCH] Falha ao persistir histórico de batalhas online:", error);
      return false;
    }
  };
  const recordOnlineBattle = (
    room: MatchRoom,
    winnerUsername: string,
    reason: OnlineBattleHistoryRecord['reason']
  ) => {
    const existing = onlineBattleHistory.get(room.id);
    if (existing) return existing;

    const winner = winnerUsername.trim().toLowerCase();
    if (!room.players.some(player => player.username === winner)) return null;

    const record: OnlineBattleHistoryRecord = {
      roomId: room.id,
      players: [
        { username: room.players[0].username, name: room.players[0].name || room.players[0].username },
        { username: room.players[1].username, name: room.players[1].name || room.players[1].username },
      ],
      winnerUsername: winner,
      finishedAt: new Date().toISOString(),
      reason,
    };
    onlineBattleHistory.set(room.id, record);
    if (!saveOnlineBattleHistory()) {
      onlineBattleHistory.delete(room.id);
      return null;
    }
    return record;
  };
  const hashSessionToken = (token: string) => createHash("sha256").update(token).digest("hex");
  const saveAccountSessions = () => {
    try {
      fs.writeFileSync(ACCOUNT_SESSIONS_FILE, JSON.stringify(accountSessions, null, 2));
      return true;
    } catch (error) {
      console.error("[AUTH] Falha ao persistir sessões de conta:", error);
      return false;
    }
  };
  const createSessionTicket = (username: string) => {
    const ticket = randomBytes(32).toString("hex");
    sessionTickets.set(ticket, { username, expiresAt: Date.now() + 120000 });
    return ticket;
  };
  const validSessionInput = (username: unknown, token: unknown) =>
    typeof username === "string" &&
    username.trim().length > 0 &&
    username.trim().length <= 100 &&
    typeof token === "string" &&
    /^[a-f0-9-]{32,128}$/i.test(token);

  setInterval(() => {
    const now = Date.now();
    for (const [ticket, entry] of sessionTickets) {
      if (entry.expiresAt <= now) sessionTickets.delete(ticket);
    }
  }, 60000).unref();

  // API routes
  app.get("/api/health", (req, res) => {
    const health: Record<string, unknown> = {
      status: "ok",
      version: "match-persistence-v2",
      rooms: Object.keys(activeRooms).length,
    };
    if (process.env.ENABLE_RUNTIME_METRICS === "true") {
      const cpu = process.cpuUsage();
      const memory = process.memoryUsage();
      health.runtime = {
        rssBytes: memory.rss,
        heapUsedBytes: memory.heapUsed,
        cpuUserMicros: cpu.user,
        cpuSystemMicros: cpu.system,
        uptimeSeconds: process.uptime(),
      };
    }
    res.json(health);
  });

  app.get("/api/migration/export", (req, res) => {
    const expected = process.env.DATA_MIGRATION_TOKEN;
    const supplied = req.get("X-Data-Migration-Token");
    if (!expected || !supplied) return res.status(404).json({ error: "Not found." });
    const expectedBytes = Buffer.from(expected);
    const suppliedBytes = Buffer.from(supplied);
    if (expectedBytes.length !== suppliedBytes.length || !timingSafeEqual(expectedBytes, suppliedBytes)) {
      return res.status(404).json({ error: "Not found." });
    }

    const roomCount = Object.keys(activeRooms).length;
    if (roomCount > 0) {
      return res.status(409).json({
        error: "A exportação foi bloqueada até as partidas ativas do backend legado terminarem.",
        activeRooms: roomCount,
      });
    }

    res.setHeader("Cache-Control", "no-store, private");
    res.setHeader("Pragma", "no-cache");
    res.json({
      users: readJSON<any[]>(USERS_FILE, []),
      accountSessions,
      config: {
        characters: readJSON<any[]>(CHARACTERS_FILE, DEFAULT_CHARACTERS),
        quests: readJSON<any[]>(QUESTS_FILE, []),
        shop: readJSON<any[]>(SHOP_FILE, []),
        events: readJSON<any[]>(EVENTS_FILE, []),
        ranks: readJSON<any[]>(RANKS_FILE, []),
        banners: readJSON<any[]>(BANNERS_FILE, []),
        frames: readJSON<any[]>(FRAMES_FILE, []),
        cards: readJSON<any[]>(CARDS_FILE, []),
        cardPacks: readJSON<any[]>(CARD_PACKS_FILE, []),
        recurringQuestSettings: readJSON<unknown>(RECURRING_QUEST_SETTINGS_FILE, getDefaultRecurringQuestSettings()),
      },
      onlineBattleHistory: Object.fromEntries(onlineBattleHistory),
      activeRooms: roomCount,
      exportedAt: new Date().toISOString(),
    });
  });

  // User auth api
  app.post("/api/auth/register", (req, res) => {
    const { username, password, name, photoUrl } = req.body;
    if (!username || !password || !name) {
      return res.status(400).json({ error: "Nome de usuário, senha e nome de exibição são obrigatórios." });
    }

    const cleanUsername = username.trim().toLowerCase();
    if (cleanUsername === "convidado") {
      return res.status(400).json({ error: "O acesso de visitante não está disponível. Crie ou acesse uma conta." });
    }
    const users = readJSON<any[]>(USERS_FILE, []);

    const exists = users.find((u) => u.username === cleanUsername);
    if (exists) {
      return res.status(400).json({ error: "Este nome de usuário já está sendo utilizado." });
    }

    const newUser = {
      username: cleanUsername,
      password: password, // Simple plain password as requested
      name: name.trim(),
      photoUrl: photoUrl || "https://raw.githubusercontent.com/naruto-unison/naruto-unison/master/static/img/ninja/naruto-uzumaki/icon.jpg",
      createdAt: new Date().toISOString(),
      lastLoginAt: new Date().toISOString(),
    };

    users.push(newUser);
    writeJSON(USERS_FILE, users);

    res.json({
      success: true,
      sessionTicket: createSessionTicket(newUser.username),
      user: { username: newUser.username, name: newUser.name, photoUrl: newUser.photoUrl, createdAt: newUser.createdAt }
    });
  });

  app.post("/api/auth/login", (req, res) => {
    const { username, password } = req.body;
    if (!username || !password) {
      return res.status(400).json({ error: "Usuário e senha são obrigatórios." });
    }

    const cleanUsername = username.trim().toLowerCase();
    if (cleanUsername === "convidado") {
      return res.status(400).json({ error: "O acesso de visitante não está disponível. Acesse uma conta." });
    }
    const users = readJSON<any[]>(USERS_FILE, []);

    const user = users.find((u) => u.username === cleanUsername && u.password === password);
    if (!user) {
      return res.status(400).json({ error: "Usuário ou senha incorretos." });
    }
    user.lastLoginAt = new Date().toISOString();
    writeJSON(USERS_FILE, users);

    res.json({
      success: true,
      sessionTicket: createSessionTicket(user.username),
      user: { username: user.username, name: user.name, photoUrl: user.photoUrl, createdAt: user.createdAt }
    });
  });

  app.post("/api/auth/google", async (req, res) => {
    const { idToken } = req.body || {};
    if (typeof idToken !== "string" || !idToken) {
      return res.status(400).json({ error: "Token de identidade Google inválido." });
    }

    let claims: FirebaseIdClaims | null;
    try {
      claims = await verifyFirebaseIdToken(idToken);
    } catch (error) {
      console.error("[AUTH] Não foi possível validar a identidade Google:", error);
      return res.status(502).json({ error: "Não foi possível validar a identidade Google." });
    }
    if (!claims?.sub || !claims.email) {
      return res.status(401).json({ error: "A identidade Google não pôde ser confirmada." });
    }

    const googleSubject = `${FIREBASE_PROJECT_ID}:${claims.sub}`;
    const users = readJSON<Array<{
      username: string;
      password?: string;
      googleId?: string;
      email?: string;
      name?: string;
      photoUrl?: string;
      createdAt?: string;
      lastLoginAt?: string;
    }>>(USERS_FILE, []);
    let user = users.find(account => account.googleId === googleSubject);
    let isNewAccount = false;

    if (!user) {
      const emailUsername = claims.email.split("@")[0].toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 80) || "google_user";
      const baseUsername = emailUsername === "convidado" ? "google_user" : emailUsername;
      let username = baseUsername;
      let suffix = 1;
      while (users.some(account => account.username === username)) {
        const suffixText = `_${suffix++}`;
        username = `${baseUsername.slice(0, 80 - suffixText.length)}${suffixText}`;
      }
      user = {
        username,
        password: "",
        googleId: googleSubject,
        email: claims.email,
        name: claims.name?.slice(0, 100) || username,
        photoUrl: claims.picture?.slice(0, 2048) || "https://raw.githubusercontent.com/naruto-unison/naruto-unison/master/static/img/ninja/naruto-uzumaki/icon.jpg",
        createdAt: new Date().toISOString(),
        lastLoginAt: new Date().toISOString(),
      };
      users.push(user);
      isNewAccount = true;
    } else {
      user.googleId = googleSubject;
      if (typeof user.email !== "string") user.email = claims.email;
      if (claims.name) user.name = claims.name.slice(0, 100);
      if (claims.picture) user.photoUrl = claims.picture.slice(0, 2048);
    }
    if (user.username.trim().toLowerCase() === "convidado") {
      return res.status(403).json({ error: "O acesso de visitante não está disponível. Acesse uma conta." });
    }
    user.lastLoginAt = new Date().toISOString();
    writeJSON(USERS_FILE, users);

    res.json({
      success: true,
      isNewAccount,
      sessionTicket: createSessionTicket(user.username),
      user: { username: user.username, name: user.name, photoUrl: user.photoUrl, createdAt: user.createdAt },
    });
  });

  app.post("/api/auth/session/claim", (req, res) => {
    const { username, sessionToken, sessionTicket, initialVillageId } = req.body;
    if (!validSessionInput(username, sessionToken) || typeof sessionTicket !== "string") {
      return res.status(400).json({ error: "Dados da sessão inválidos." });
    }
    if (initialVillageId !== undefined && !isVillageId(initialVillageId)) {
      return res.status(400).json({ error: "Vila inicial inválida." });
    }

    const cleanUsername = username.trim().toLowerCase();
    if (cleanUsername === "convidado") {
      return res.status(403).json({ error: "O acesso de visitante não está disponível. Entre em uma conta." });
    }
    const ticket = sessionTickets.get(sessionTicket);
    if (!ticket || ticket.username !== cleanUsername || ticket.expiresAt <= Date.now()) {
      sessionTickets.delete(sessionTicket);
      return res.status(401).json({ error: "A autenticação expirou. Entre novamente." });
    }
    if (isVillageId(initialVillageId)) {
      const users = readJSON<any[]>(USERS_FILE, []);
      const profile = users.find(user => user.username?.toLowerCase() === cleanUsername);
      if (profile) {
        let changed = false;
        const hasSavedVillage = typeof profile.village === "string" && profile.village.trim().length > 0;
        if (!hasSavedVillage) {
          profile.village = initialVillageId;
          profile.villageChangeCount = 0;
          changed = true;
        } else if (!Number.isInteger(profile.villageChangeCount) || profile.villageChangeCount < 0) {
          profile.villageChangeCount = 0;
          changed = true;
        }
        if (typeof profile.ryos !== "number" || !Number.isFinite(profile.ryos)) {
          profile.ryos = 1500;
          changed = true;
        }
        if (changed && !persistAccountUsers(users)) {
          return res.status(500).json({ error: "Não foi possível salvar a vila inicial neste servidor." });
        }
      }
    }
    sessionTickets.delete(sessionTicket);

    const tokenHash = hashSessionToken(sessionToken);
    let account = accountSessions[cleanUsername];
    if (!account) {
      account = { activeTokenHash: tokenHash, pendingTokenHashes: [], lastActiveAt: Date.now() };
      accountSessions[cleanUsername] = account;
      if (!saveAccountSessions()) {
        delete accountSessions[cleanUsername];
        return res.status(500).json({ error: "Não foi possível salvar a sessão neste servidor." });
      }
      return res.json({ success: true, status: "active" });
    }

    if (account.activeTokenHash === tokenHash) {
      account.lastActiveAt = Date.now();
      if (!saveAccountSessions()) {
        return res.status(500).json({ error: "Não foi possível renovar a sessão da conta." });
      }
      return res.json({ success: true, status: "active" });
    }

    if (!Number.isFinite(account.lastActiveAt) || Date.now() - account.lastActiveAt! >= sessionBattleLeaseMs) {
      const previousActiveTokenHash = account.activeTokenHash;
      const previousPendingTokenHashes = account.pendingTokenHashes;
      const previousLastActiveAt = account.lastActiveAt;
      account.activeTokenHash = tokenHash;
      account.pendingTokenHashes = [];
      account.lastActiveAt = Date.now();
      if (!saveAccountSessions()) {
        account.activeTokenHash = previousActiveTokenHash;
        account.pendingTokenHashes = previousPendingTokenHashes;
        account.lastActiveAt = previousLastActiveAt;
        return res.status(500).json({ error: "Não foi possível recuperar a sessão inativa." });
      }
      return res.json({ success: true, status: "active" });
    }

    if (account.pendingTokenHashes.length !== 1 || account.pendingTokenHashes[0] !== tokenHash) {
      const previousPendingTokenHashes = account.pendingTokenHashes;
      account.pendingTokenHashes = [tokenHash];
      if (!saveAccountSessions()) {
        account.pendingTokenHashes = previousPendingTokenHashes;
        return res.status(500).json({ error: "Não foi possível salvar a solicitação de sessão." });
      }
    }
    res.json({ success: true, status: "pending" });
  });

  app.post("/api/auth/session/status", (req, res) => {
    const { username, sessionToken } = req.body;
    if (!validSessionInput(username, sessionToken)) {
      return res.status(400).json({ error: "Dados da sessão inválidos." });
    }

    const account = accountSessions[username.trim().toLowerCase()];
    if (!account) return res.json({ success: true, status: "revoked" });

    const tokenHash = hashSessionToken(sessionToken);
    if (account.activeTokenHash === tokenHash) {
      return res.json({
        success: true,
        status: "active",
        takeoverRequested: account.pendingTokenHashes.length > 0
      });
    }
    if (account.pendingTokenHashes.includes(tokenHash)) {
      return res.json({ success: true, status: "pending" });
    }
    res.json({ success: true, status: "revoked" });
  });

  app.post("/api/auth/session/takeover", (req, res) => {
    const { username, sessionToken, requestingSessionToken } = req.body;
    if (!validSessionInput(username, sessionToken) || (
      requestingSessionToken !== undefined &&
      !validSessionInput(username, requestingSessionToken)
    )) {
      return res.status(400).json({ error: "Dados da sessão inválidos." });
    }

    const cleanUsername = username.trim().toLowerCase();
    const account = accountSessions[cleanUsername];
    if (!account) return res.status(409).json({ error: "A sessão ativa já foi encerrada." });

    const currentTokenHash = hashSessionToken(sessionToken);
    const requestingTokenHash = requestingSessionToken
      ? hashSessionToken(requestingSessionToken)
      : account.pendingTokenHashes[0];
    if (!requestingTokenHash) {
      return res.status(409).json({ error: "Não há outro aparelho aguardando acesso." });
    }
    const isActiveSession = account.activeTokenHash === currentTokenHash;
    const isPendingSession = account.pendingTokenHashes.includes(currentTokenHash);
    const requestedSessionExists = account.pendingTokenHashes.includes(requestingTokenHash);
    if ((!isActiveSession && !isPendingSession) || !requestedSessionExists) {
      return res.status(409).json({ error: "A solicitação de acesso não está mais disponível." });
    }

    const previousActiveTokenHash = account.activeTokenHash;
    const previousPendingTokenHashes = account.pendingTokenHashes;
    const previousLastActiveAt = account.lastActiveAt;
    account.activeTokenHash = requestingTokenHash;
    account.pendingTokenHashes = [];
    account.lastActiveAt = Date.now();
    if (!saveAccountSessions()) {
      account.activeTokenHash = previousActiveTokenHash;
      account.pendingTokenHashes = previousPendingTokenHashes;
      account.lastActiveAt = previousLastActiveAt;
      return res.status(500).json({ error: "Não foi possível concluir a troca de aparelho." });
    }
    forfeitMatchesOnSessionTakeover(cleanUsername);
    res.json({ success: true });
  });

  app.post("/api/auth/session/cancel", (req, res) => {
    const { username, sessionToken } = req.body;
    if (!validSessionInput(username, sessionToken)) {
      return res.status(400).json({ error: "Dados da sessão inválidos." });
    }

    const cleanUsername = username.trim().toLowerCase();
    const account = accountSessions[cleanUsername];
    if (account) {
      const tokenHash = hashSessionToken(sessionToken);
      const previousPendingTokenHashes = account.pendingTokenHashes;
      if (account.activeTokenHash === tokenHash) {
        account.pendingTokenHashes = [];
      } else {
        account.pendingTokenHashes = account.pendingTokenHashes.filter(hash => hash !== tokenHash);
      }
      if (!saveAccountSessions()) {
        account.pendingTokenHashes = previousPendingTokenHashes;
        return res.status(500).json({ error: "Não foi possível cancelar a solicitação." });
      }
    }
    res.json({ success: true });
  });

  app.post("/api/auth/session/release", (req, res) => {
    const { username, sessionToken } = req.body;
    if (!validSessionInput(username, sessionToken)) {
      return res.status(400).json({ error: "Dados da sessão inválidos." });
    }

    const cleanUsername = username.trim().toLowerCase();
    const account = accountSessions[cleanUsername];
    if (account && account.activeTokenHash === hashSessionToken(sessionToken)) {
      delete accountSessions[cleanUsername];
      if (!saveAccountSessions()) {
        accountSessions[cleanUsername] = account;
        return res.status(500).json({ error: "Não foi possível encerrar a sessão neste servidor." });
      }
    }
    res.json({ success: true });
  });

  app.post("/api/auth/session/heartbeat", (req, res) => {
    const { username, sessionToken } = req.body;
    if (!validSessionInput(username, sessionToken)) {
      return res.status(400).json({ error: "Dados da sessão inválidos." });
    }
    const account = accountSessions[username.trim().toLowerCase()];
    if (!account || account.activeTokenHash !== hashSessionToken(sessionToken)) {
      return res.json({ success: true, status: "revoked" });
    }
    const previousLastActiveAt = account.lastActiveAt;
    account.lastActiveAt = Date.now();
    if (!saveAccountSessions()) {
      account.lastActiveAt = previousLastActiveAt;
      return res.status(500).json({ error: "Não foi possível renovar a sessão durante a batalha." });
    }
    res.json({
      success: true,
      status: "active",
      takeoverRequested: account.pendingTokenHashes.length > 0,
    });
  });

  app.post("/api/auth/session/unlock", (req, res) => {
    const { username, sessionToken } = req.body;
    if (!validSessionInput(username, sessionToken)) {
      return res.status(400).json({ error: "Dados da sessão inválidos." });
    }
    const account = accountSessions[username.trim().toLowerCase()];
    if (account && account.activeTokenHash === hashSessionToken(sessionToken)) {
      const previousLastActiveAt = account.lastActiveAt;
      account.lastActiveAt = 0;
      if (!saveAccountSessions()) {
        account.lastActiveAt = previousLastActiveAt;
        return res.status(500).json({ error: "Não foi possível liberar a sessão da batalha." });
      }
    }
    res.json({ success: true });
  });

  app.post("/api/user/village/change", requireActiveMatchSession, (req, res) => {
    const { username, village } = req.body;
    if (typeof username !== "string" || !isVillageId(village)) {
      return res.status(400).json({ error: "Vila inválida." });
    }
    const cleanUsername = username.trim().toLowerCase();
    if (cleanUsername === "convidado") {
      return res.status(403).json({ error: "Entre em uma conta para trocar de vila." });
    }
    const users = readJSON<any[]>(USERS_FILE, []);
    const profile = users.find(user => user.username?.toLowerCase() === cleanUsername);
    if (!profile) return res.status(404).json({ error: "Usuário não encontrado." });
    if (profile.village === village) {
      const { password: _password, googleId: _googleId, email: _email, ...publicProfile } = profile;
      return res.json({ success: true, changed: false, charged: 0, user: publicProfile });
    }

    const currentCount = Number.isInteger(profile.villageChangeCount) && profile.villageChangeCount >= 0
      ? profile.villageChangeCount
      : 0;
    const isInitialVillage = typeof profile.village !== "string" || profile.village.trim().length === 0;
    const charged = isInitialVillage || currentCount === 0 ? 0 : 100;
    const ryos = typeof profile.ryos === "number" && Number.isFinite(profile.ryos)
      ? profile.ryos
      : 1500;
    if (ryos < charged) return res.status(409).json({ error: "Você não tem Ryos suficientes para trocar de vila." });

    profile.village = village;
    profile.villageChangeCount = currentCount + 1;
    profile.ryos = ryos - charged;
    if (!persistAccountUsers(users)) {
      return res.status(500).json({ error: "Não foi possível salvar a troca de vila." });
    }
    const { password: _password, googleId: _googleId, email: _email, ...publicProfile } = profile;
    res.json({ success: true, changed: true, charged, user: publicProfile });
  });

  app.put("/api/user/profile", requireActiveMatchSession, (req, res) => {
    const { username, name, photoUrl, xp, rank, wins, losses, gems, title, equippedFrame, equippedFrameUrl, equippedBannerUrl, equippedBannerPositionX, equippedBannerPositionY } = req.body;
    if (!username) {
      return res.status(400).json({ error: "Nome de usuário é obrigatório." });
    }

    const cleanUsername = username.trim().toLowerCase();
    const users = readJSON<any[]>(USERS_FILE, []);

    const userIdx = users.findIndex((u) => u.username === cleanUsername);
    if (userIdx === -1) {
      return res.status(404).json({ error: "Usuário não encontrado." });
    }

    if (name) users[userIdx].name = name.trim();
    if (photoUrl) users[userIdx].photoUrl = photoUrl;
    if (typeof xp === 'number') users[userIdx].xp = Math.max(0, xp);
    if (rank) users[userIdx].rank = rank;
    if (typeof wins === 'number') users[userIdx].wins = wins;
    if (typeof losses === 'number') users[userIdx].losses = losses;
    if (typeof gems === 'number') users[userIdx].gems = gems;
    if (title) users[userIdx].title = title;
    if (equippedFrame) users[userIdx].equippedFrame = equippedFrame;
    if (equippedFrameUrl !== undefined) users[userIdx].equippedFrameUrl = equippedFrameUrl;
    if (equippedBannerUrl !== undefined) users[userIdx].equippedBannerUrl = equippedBannerUrl;
    for (const field of ["equippedCharacterSkins", "equippedShopSkins", "equippedSkillSkins"] as const) {
      const value = req.body[field];
      if (value === undefined) continue;
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        return res.status(400).json({ error: `O mapa de skins equipadas (${field}) é inválido.` });
      }
      const entries = Object.entries(value);
      if (entries.length > 500 || entries.some(([key, skinId]) =>
        !key || key.length > 200 || ["__proto__", "constructor", "prototype"].includes(key) ||
        typeof skinId !== "string" || !skinId || skinId.length > 200
      )) {
        return res.status(400).json({ error: `O mapa de skins equipadas (${field}) é inválido.` });
      }
      users[userIdx][field] = Object.fromEntries(entries);
    }
    if (typeof equippedBannerPositionX === 'number' && Number.isFinite(equippedBannerPositionX) && equippedBannerPositionX >= 0 && equippedBannerPositionX <= 100) {
      users[userIdx].equippedBannerPositionX = equippedBannerPositionX;
    }
    if (typeof equippedBannerPositionY === 'number' && Number.isFinite(equippedBannerPositionY) && equippedBannerPositionY >= 0 && equippedBannerPositionY <= 100) {
      users[userIdx].equippedBannerPositionY = equippedBannerPositionY;
    }
    if (Array.isArray(req.body.collectedCardIds)) users[userIdx].collectedCardIds = req.body.collectedCardIds;
    if (req.body.tutorialRewardClaimed === true && users[userIdx].tutorialRewardClaimed !== true) {
      const configuredCards = readJSON<NinjaCard[]>(CARDS_FILE, []);
      const cards = configuredCards.length > 0 ? configuredCards : buildDefaultCards();
      const randomValues = randomBytes(8);
      let rewardCardIds: [string, string];
      try {
        rewardCardIds = selectTutorialRewardCardIds(cards, [
          randomValues.readUInt32BE(0) / 0x1_0000_0000,
          randomValues.readUInt32BE(4) / 0x1_0000_0000,
        ]);
      } catch (error) {
        return res.status(503).json({
          error: error instanceof Error ? error.message : "Não foi possível sortear os cards do tutorial.",
        });
      }

      const collectedCardIds = Array.isArray(users[userIdx].collectedCardIds)
        ? users[userIdx].collectedCardIds.filter((id: unknown): id is string => typeof id === "string")
        : [];
      users[userIdx].collectedCardIds = [...collectedCardIds, ...rewardCardIds];
      users[userIdx].tutorialRewardCardIds = rewardCardIds;
      users[userIdx].tutorialRewardClaimed = true;
    }
    if (req.body.characterSelectSkinGuideSeen === true) users[userIdx].characterSelectSkinGuideSeen = true;

    if (!persistAccountUsers(users)) {
      return res.status(500).json({ error: "Não foi possível salvar as skins e os dados da conta." });
    }

    const { password: _password, googleId: _googleId, email: _email, ...publicUser } = users[userIdx];
    res.json({ success: true, user: publicUser });
  });

  app.get("/api/user/profile", (req, res) => {
    const username = String(req.query.username || "").trim().toLowerCase();
    if (!username) {
      return res.status(400).json({ error: "Nome de usuário é obrigatório." });
    }
    const users = readJSON<any[]>(USERS_FILE, []);
    const user = users.find((u) => u.username === username);
    if (!user) {
      return res.status(404).json({ error: "Usuário não encontrado." });
    }
    const { password: _password, googleId: _googleId, email: _email, ...publicUser } = user;
    res.json({ success: true, user: publicUser });
  });

  // ==========================================
  // MATCHMAKING AND MULTIPLAYER GAME SYSTEM (1v1)
  // ==========================================
  // Rebuild (clean): the server is the single source of truth for turn
  // initiative via a per-room random `seed`. Both clients derive whose turn
  // it is each round from the SAME deterministic PRNG, so they can never
  // disagree (this eliminates the old "turno não passa" / "finalizar 2x" /
  // "ambos aguardando" race that came from each client computing initiative
  // independently). Turn actions are stored per player-slot [0,1]; a round
  // resolves locally on each client once both slots for that turn are filled.

  interface PlayerSlot {
    username: string;   // lowercase, unique id
    name: string;
    photoUrl: string;
    profile: any;       // full UserProfile (xp/rank/title/banner/frame…) for the enemy card
    team: any[];
  }

  interface QueuePlayer extends PlayerSlot {
    timestamp: number;
  }

  interface MatchRoom {
    id: string;
    seed: number;                                 // shared initiative seed
    players: [PlayerSlot, PlayerSlot];            // index 0 and 1
    turns: { [turn: number]: (any[] | null)[] };  // turns[t] = [actions0, actions1]
    // 🌐 AUTORIDADE DE TURNO (v13): o servidor é o dono do progresso. resolvedTurn =
    // maior número de turno cujos DOIS slots já foram submetidos. Os clientes só
    // resolvem turnos <= resolvedTurn, em ordem — impossível divergir o contador.
    resolvedTurn: number;
    // 🔄 Relatórios de estado pós-resolução (sincronia de HP/escudo/chakra):
    // cada cliente reporta o estado do PRÓPRIO esquadrão após resolver a rodada;
    // o oponente adota esses valores (a visão de cada um sobre os seus personagens
    // é autoritativa), corrigindo divergências de simulação entre clientes.
    stateReports?: { [username: string]: { turn: number; units: { [id: string]: { health: number; shield: number; isDead: boolean } }; chakra: Record<string, number> } };
    emojis: { username: string; senderName?: string; emoji: string; timestamp: number }[];
    chatMessages: { id: string; username: string; senderName: string; senderTitle?: string; text: string; timestamp: number }[];
    lastActivity: number;
    surrenderedBy: string | null;
    winnerUsername?: string | null;
    pings: [number, number];
    activityAt: [number, number];
    phaseDeadline: number;
    timeoutStreak: [number, number]; // turnos seguidos sem jogar (offline) - derrota apos 2
    surrenderReason: string | null; // 'manual' | 'timeout' | 'disconnect' | 'inactivity'
  }

  const waitingQueue: QueuePlayer[] = [];
  const activeRooms: { [id: string]: MatchRoom } = {};
  const roomSockets: Map<string, Set<WebSocket>> = new Map(); // ws por sala
  const socketUsers: Map<WebSocket, string> = new Map(); // ws -> username (para pushes direcionados)
  const lastPushBySocket: Map<WebSocket, string> = new Map(); // dedup: ultimo payload enviado por ws
  // maps a username -> which room they are in and their slot index (0 or 1)
  const userMatches: { [username: string]: { roomId: string; myIndex: 0 | 1 } } = {};

  app.get("/api/admin/accounts", requireAdminAccountSession, (_req, res) => {
    const accounts = readJSON<Array<Record<string, unknown>>>(USERS_FILE, [])
      .filter(account => typeof account.username === "string" &&
        account.username.trim().toLowerCase() !== "convidado")
      .map(account => ({
        username: String(account.username).trim().toLowerCase(),
        name: typeof account.name === "string" ? account.name : "",
        email: typeof account.email === "string" ? account.email : "",
        passwordLoginEnabled: typeof account.password === "string" && account.password.length > 0,
        googleLinked: typeof account.googleId === "string" && account.googleId.length > 0,
        ...(typeof account.createdAt === "string" ? { createdAt: account.createdAt } : {}),
        ...(typeof account.lastLoginAt === "string" ? { lastLoginAt: account.lastLoginAt } : {}),
      }))
      .sort((left, right) => Date.parse(right.createdAt || "") - Date.parse(left.createdAt || ""));
    res.set("Cache-Control", "no-store").json({ success: true, accounts });
  });

  app.get("/api/admin/accounts/history", requireAdminAccountSession, (req, res) => {
    const username = typeof req.query.username === "string" ? req.query.username.trim().toLowerCase() : "";
    if (!/^[a-z0-9_][a-z0-9_.-]{0,99}$/.test(username) || username === "convidado") {
      return res.status(400).json({ error: "ID da conta inválido." });
    }
    const matches = Array.from(onlineBattleHistory.values())
      .filter(record => record.players.some(player => player.username === username))
      .sort((left, right) => Date.parse(right.finishedAt) - Date.parse(left.finishedAt));
    res.set("Cache-Control", "no-store").json({ success: true, matches });
  });

  app.patch("/api/admin/accounts", requireAdminAccountSession, (req, res) => {
    const rawUsername = req.body?.username;
    const rawNewUsername = req.body?.newUsername;
    const rawName = req.body?.name;
    const rawEmail = req.body?.email;
    const hasEmailField = rawEmail !== undefined;
    const username = typeof rawUsername === "string" ? rawUsername.trim().toLowerCase() : "";
    const newUsername = typeof rawNewUsername === "string" ? rawNewUsername.trim().toLowerCase() : "";
    const name = typeof rawName === "string" ? rawName.trim() : "";
    const email = typeof rawEmail === "string" ? rawEmail.trim().toLowerCase() : "";
    const hasPasswordField = req.body?.password !== undefined;
    const hasPasswordChange = typeof req.body?.password === "string" && req.body.password.length > 0;
    if (!username || username.length > 100 || !newUsername || newUsername.length > 100 ||
        !/^[a-z0-9_][a-z0-9_.-]*$/i.test(newUsername) || newUsername === "convidado" ||
        !name || name.length > 100 || /[\u0000-\u001f\u007f]/.test(name) ||
        (hasEmailField && (typeof rawEmail !== "string" || email.length > 254 ||
          (email.length > 0 && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))) ||
        (hasPasswordField && typeof req.body.password !== "string") ||
        (hasPasswordChange && req.body.password.length > 256)) {
      return res.status(400).json({ error: "ID, nome de usuário, e-mail ou senha inválidos." });
    }

    const users = readJSON<Array<Record<string, any>>>(USERS_FILE, []);
    const account = users.find(user => typeof user.username === "string" &&
      user.username.trim().toLowerCase() === username);
    if (!account) return res.status(404).json({ error: "Conta não encontrada." });
    if (username === "2" && newUsername !== "2") {
      return res.status(409).json({ error: "O ID da conta administradora não pode ser alterado." });
    }
    if (newUsername !== username && users.some(user =>
      typeof user.username === "string" && user.username.trim().toLowerCase() === newUsername)) {
      return res.status(409).json({ error: "Este ID já está sendo usado por outra conta." });
    }

    const identityChanged = newUsername !== username;
    const queuedOrPlaying = waitingQueue.some(player => player.username === username) ||
      Object.values(activeRooms).some(room => room.players.some(player => player.username === username));
    if ((identityChanged || hasPasswordChange) && queuedOrPlaying) {
      return res.status(409).json({ error: "Saia da fila ou finalize a batalha desta conta antes de alterar o ID ou a senha." });
    }

    const originalUsers = JSON.parse(JSON.stringify(users)) as Array<Record<string, any>>;
    const previousSession = accountSessions[username];
    const previousHistory = identityChanged
      ? new Map(Array.from(onlineBattleHistory, ([roomId, record]) => [
        roomId,
        JSON.parse(JSON.stringify(record)) as OnlineBattleHistoryRecord,
      ]))
      : null;
    account.username = newUsername;
    account.name = name;
    if (hasEmailField) account.email = email;
    if (hasPasswordChange) account.password = req.body.password;
    if (!persistAccountUsers(users)) {
      return res.status(500).json({ error: "Não foi possível salvar as alterações da conta." });
    }

    if (identityChanged || hasPasswordChange) {
      delete accountSessions[username];
      if (!saveAccountSessions()) {
        if (previousSession) accountSessions[username] = previousSession;
        persistAccountUsers(originalUsers);
        return res.status(500).json({ error: "Não foi possível encerrar as sessões da conta." });
      }
    }

    if (identityChanged) {
      for (const record of onlineBattleHistory.values()) {
        for (const player of record.players) {
          if (player.username === username) player.username = newUsername;
        }
        if (record.winnerUsername === username) record.winnerUsername = newUsername;
      }
      if (!saveOnlineBattleHistory()) {
        onlineBattleHistory.clear();
        previousHistory?.forEach((record, roomId) => onlineBattleHistory.set(roomId, record));
        if (previousSession) accountSessions[username] = previousSession;
        saveAccountSessions();
        persistAccountUsers(originalUsers);
        return res.status(500).json({ error: "Não foi possível atualizar o histórico de batalhas da conta." });
      }
    }
    res.json({ success: true });
  });

  app.delete("/api/admin/accounts", requireAdminAccountSession, (req, res) => {
    const username = typeof req.body?.username === "string"
      ? req.body.username.trim().toLowerCase()
      : "";
    if (!username || username.length > 100 || username === "convidado") {
      return res.status(400).json({ error: "ID da conta inválido." });
    }
    if (username === "2") {
      return res.status(409).json({ error: "A conta administradora não pode ser apagada." });
    }
    if (waitingQueue.some(player => player.username === username) ||
        Object.values(activeRooms).some(room => room.players.some(player => player.username === username))) {
      return res.status(409).json({ error: "Saia da fila ou finalize a batalha desta conta antes de apagá-la." });
    }

    const users = readJSON<Array<Record<string, unknown>>>(USERS_FILE, []);
    const userIndex = users.findIndex(user => typeof user.username === "string" &&
      user.username.trim().toLowerCase() === username);
    if (userIndex < 0) return res.status(404).json({ error: "Conta não encontrada." });
    const originalUsers = [...users];
    const previousSession = accountSessions[username];
    users.splice(userIndex, 1);
    if (!persistAccountUsers(users)) {
      return res.status(500).json({ error: "Não foi possível apagar a conta." });
    }
    delete accountSessions[username];
    if (!saveAccountSessions()) {
      if (previousSession) accountSessions[username] = previousSession;
      persistAccountUsers(originalUsers);
      return res.status(500).json({ error: "Não foi possível encerrar as sessões da conta apagada." });
    }
    res.json({ success: true });
  });

  // 💾 PERSISTÊNCIA DE SALAS — sem isso, um restart do servidor (deploy/spin-down
  // do Render) apagava TODAS as partidas ativas da memória e ambos os clientes
  // ficavam eternamente em "Aguardando oponente" + erros de conexão (404 de sala).
  const persistRoomsState = () => {
    writeJSON(MATCH_ROOMS_FILE, { rooms: activeRooms, matches: userMatches });
  };

  // Objeto leve de sala (mesmo formato do push room-state). full=true inclui
  // historico completo de turnos + nomes/fotos (usado no join/reconexão).
  const lightRoomObject = (room: MatchRoom, full?: boolean) => ({
    id: room.id,
    seed: room.seed,
    players: full
      ? room.players.map(p => ({ username: p.username, name: p.name, photoUrl: p.photoUrl }))
      : room.players.map(p => ({ username: p.username })),
    turnActions: full ? room.turns : (() => {
      const turnActions: { [turn: number]: (any[] | null)[] } = {};
      const cur = (room.resolvedTurn ?? 0) + 1;
      for (let t = Math.max(1, cur - 1); t <= cur + 1; t++) if (room.turns[t]) turnActions[t] = room.turns[t];
      return turnActions;
    })(),
    resolvedTurn: room.resolvedTurn ?? 0,
    stateReports: full ? (room.stateReports || {}) : undefined, // nos pushes enxutos o relato chega via evento {type:'report'}
    surrenderedBy: room.surrenderedBy || null,
    winnerUsername: room.winnerUsername || null,
    surrenderReason: (room as any).surrenderReason || null,
    phaseDeadline: room.phaseDeadline ?? Date.now() + 60000,
  });

  const broadcastRoomState = (roomId: string, opts?: { full?: boolean; exclude?: string | null }) => {
    const room = activeRooms[roomId];
    if (!room) return;
    const payload = JSON.stringify({ type: 'room-state', room: lightRoomObject(room, opts?.full) });
    const excl = opts?.exclude ?? null;
    const set = roomSockets.get(roomId);
    if (!set) return;
    for (const ws of set) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      // push direcionado: não ecoa para quem gerou a mutação (já sabe via resposta HTTP/estado local)
      if (excl && socketUsers.get(ws) === excl) continue;
      // dedup: se o payload é idêntico ao último enviado para ESTE socket, pula (economia pura)
      if (lastPushBySocket.get(ws) === payload) continue;
      lastPushBySocket.set(ws, payload);
      try { ws.send(payload); } catch {}
    }
  };

  // Evento pontual minúsculo (chat/emoji) para os sockets da sala
  const sendToRoom = (roomId: string, obj: any, opts?: { exclude?: string | null }) => {
    const set = roomSockets.get(roomId);
    if (!set) return;
    const payload = JSON.stringify(obj);
    const excl = opts?.exclude ?? null;
    for (const ws of set) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      if (excl && socketUsers.get(ws) === excl) continue;
      try { ws.send(payload); } catch {}
    }
  };
  let roomsDirty = false;
  let roomsSaveTimer: ReturnType<typeof setTimeout> | null = null;
  const markRoomsDirty = () => {
    roomsDirty = true;
    if (!roomsSaveTimer) {
      roomsSaveTimer = setTimeout(() => {
        roomsSaveTimer = null;
        if (roomsDirty) {
          roomsDirty = false;
          persistRoomsState();
        }
      }, 400);
    }
  };

  // Restaura salas/matchings sobreviventes de uma execução anterior. A fila de
  // matchmaking NÃO é restaurada de propósito: entradas velhas pareariam fantasmas.
  try {
    const saved = readJSON<{ rooms: { [id: string]: MatchRoom } | MatchRoom[]; matches: { [username: string]: { roomId: string; myIndex: 0 | 1 } } }>(MATCH_ROOMS_FILE, { rooms: {}, matches: {} });
    if (saved && typeof saved === "object") {
      const savedRooms = Array.isArray(saved.rooms) ? [] : (saved.rooms || {});
      for (const id in savedRooms) {
        const r = savedRooms[id];
        if (r && r.id && Array.isArray(r.players) && r.players.length === 2) {
          // Pings/lastActivity RENOVADOS na restauração: pings velhos do disco fariam
          // o primeiro poll pós-restart marcar o oponente como rendido ("desconectado")
          // antes mesmo dele voltar a pingar. Com pings frescos, ambos os jogadores têm
          // uma janela completa de 60s para provar que ainda estão vivos.
          const fresh = Date.now();
          activeRooms[id] = {
            ...r,
            resolvedTurn: typeof r.resolvedTurn === "number" ? r.resolvedTurn : 0,
            winnerUsername: typeof r.winnerUsername === "string" ? r.winnerUsername : null,
            emojis: r.emojis || [],
            chatMessages: r.chatMessages || [],
            pings: [fresh, fresh],
            activityAt: [fresh, fresh],
            lastActivity: fresh,
            phaseDeadline: typeof (r as any).phaseDeadline === "number" ? (r as any).phaseDeadline : fresh + 60000,
            timeoutStreak: Array.isArray((r as any).timeoutStreak) ? (r as any).timeoutStreak : [0, 0],
            surrenderReason: typeof (r as any).surrenderReason === "string" ? (r as any).surrenderReason : null,
          };
        }
      }
      for (const username in (saved.matches || {})) {
        const m = saved.matches[username];
        if (m && m.roomId && activeRooms[m.roomId]) {
          userMatches[username] = m;
        }
      }
      if (Object.keys(activeRooms).length > 0) {
        console.log(`[MATCH] ${Object.keys(activeRooms).length} sala(s) restaurada(s) do disco.`);
        markRoomsDirty();
      }
    }
  } catch (err) {
    console.error("[MATCH] Falha ao restaurar salas persistidas:", err);
  }

  const slotOf = (room: MatchRoom, username: string): 0 | 1 | -1 => {
    if (room.players[0].username === username) return 0;
    if (room.players[1].username === username) return 1;
    return -1;
  };
  const touchPlayerActivity = (room: MatchRoom, slot: 0 | 1, now: number) => {
    room.pings[slot] = now;
    room.lastActivity = now;
    if (now - room.activityAt[slot] >= 5000) room.activityAt[slot] = now;
  };
  const forfeitIfInactive = (room: MatchRoom, now: number): boolean => {
    if (room.surrenderedBy || room.winnerUsername) return false;
    const inactiveSlot = getInactiveMatchSlot(room.activityAt, now);
    if (inactiveSlot === null) return false;
    const loserUsername = room.players[inactiveSlot].username;
    const winner = room.players[inactiveSlot === 0 ? 1 : 0];
    room.surrenderedBy = loserUsername;
    room.surrenderReason = "inactivity";
    room.phaseDeadline = now + 60000;
    if (!recordOnlineBattle(room, winner.username, "inactivity")) {
      console.error(`[MATCH] Não foi possível registrar a vitória por inatividade da sala ${room.id}.`);
    }
    markRoomsDirty();
    try { broadcastRoomState(room.id); } catch {}
    return true;
  };

  function requireActiveMatchSession(req: express.Request, res: express.Response, next: express.NextFunction) {
    const rawUsername = req.body?.username ?? req.query.username;
    const username = typeof rawUsername === "string" ? rawUsername.trim().toLowerCase() : "";
    if (!username) return res.status(400).json({ error: "Nome de usuário é obrigatório." });
    if (username === "convidado") {
      return res.status(403).json({ error: "O acesso de visitante não está disponível. Entre em uma conta." });
    }

    const sessionToken = req.get("X-Account-Session");
    const account = accountSessions[username];
    if (!hasActiveAccountSession(username, sessionToken, account)) {
      return res.status(401).json({ error: "Sessão da conta ausente ou revogada. Entre novamente." });
    }
    next();
  }

  const hasActiveAccountSession = (
    username: string,
    sessionToken: unknown,
    account = accountSessions[username],
  ) => (process.env.NODE_ENV !== "production" &&
      process.env.ENABLE_LOAD_TEST_AUTH === "true" &&
      /^loadtest_[a-z0-9_]{1,80}$/.test(username)) ||
    (typeof sessionToken === "string" &&
      validSessionInput(username, sessionToken) &&
      !!account &&
      account.activeTokenHash === hashSessionToken(sessionToken));

  function requireAdminAccountSession(req: express.Request, res: express.Response, next: express.NextFunction) {
    const username = String(req.get("X-Account-Username") || "").trim().toLowerCase();
    if (username !== "2" || !hasActiveAccountSession(username, req.get("X-Account-Session"))) {
      return res.status(403).json({ error: "Apenas o administrador autenticado pode gerenciar contas." });
    }
    next();
  }

  const globalConfigWritePaths = new Set([
    "/api/characters", "/api/ranks", "/api/shop", "/api/shop/tab-order", "/api/shop/theme", "/api/events",
    "/api/banners", "/api/frames", "/api/cards", "/api/cards/packs", "/api/cards/roulette-settings",
    "/api/cards/roulette-cost",
    "/api/quests", "/api/recurring-quest-settings", "/api/ai-settings", "/api/config/import",
  ]);
  app.use((req, res, next) => {
    if (req.method !== "POST" || !globalConfigWritePaths.has(req.path)) return next();
    const username = req.get("X-Account-Username")?.trim().toLowerCase();
    if (username !== "2") {
      return res.status(username ? 403 : 401).json({
        error: "Somente a conta administradora pode alterar as configurações globais.",
      });
    }
    if (!hasActiveAccountSession(username, req.get("X-Account-Session"))) {
      return res.status(401).json({ error: "A sessão da conta administradora está ausente ou foi revogada." });
    }
    next();
  });

  const resolveAuthoritativeTeam = (submittedTeam: unknown) => {
    if (!isValidMatchTeam(submittedTeam)) return null;
    const characters = getAuthoritativeCharacters();
    const byId = new Map(characters.filter(character => character && typeof character.id === "string").map(character => [character.id, character]));

    const resolved = submittedTeam.map(submitted => {
      const official = byId.get(submitted.id);
      if (!official || official.enabled === false || !Array.isArray(official.skills) || official.skills.length === 0) return null;
      const selectedSkinId = typeof (submitted as any).selectedSkinId === "string"
        ? (submitted as any).selectedSkinId.slice(0, 100)
        : undefined;
      const selectedSkinUrl = typeof (submitted as any).selectedSkinUrl === "string"
        ? (submitted as any).selectedSkinUrl.slice(0, 2048)
        : undefined;
      return stripLargeInlineMedia({ ...official, selectedSkinId, selectedSkinUrl });
    });
    return resolved.every(Boolean) ? resolved : null;
  };

  let authoritativeCharactersCache: any[] | null = null;
  let authoritativeCharactersCacheFileVersion: string | null = null;
  let authoritativeCharactersRevision = 0;
  function getAuthoritativeCharacters(fileStats?: fs.Stats) {
    const currentFileStats = fileStats ||
      (fs.existsSync(CHARACTERS_FILE) ? fs.statSync(CHARACTERS_FILE) : undefined);
    const fileVersion = currentFileStats
      ? `${currentFileStats.size}:${currentFileStats.mtimeMs}`
      : null;
    if (authoritativeCharactersCache && authoritativeCharactersCacheFileVersion === fileVersion) {
      return authoritativeCharactersCache;
    }
    const configuredCharacters = readJSON<any[]>(CHARACTERS_FILE, []);
    const characters = Array.isArray(configuredCharacters) && configuredCharacters.length > 0
      ? configuredCharacters
      : DEFAULT_CHARACTERS;
    authoritativeCharactersCache = characters;
    authoritativeCharactersCacheFileVersion = fileVersion;
    return authoritativeCharactersCache;
  }

  function stripLargeInlineMedia(value: any): any {
    if (Array.isArray(value)) return value.map(stripLargeInlineMedia);
    if (!value || typeof value !== "object") return value;
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (typeof entry === "string" && /^data:(?:image|video)\//i.test(entry) && entry.length > 2000) continue;
      result[key] = stripLargeInlineMedia(entry);
    }
    return result;
  }

  function forfeitMatchesOnSessionTakeover(username: string) {
    for (const room of Object.values(activeRooms)) {
      if (room.surrenderedBy || room.winnerUsername) continue;
      const forfeitingSlot = slotOf(room, username);
      if (forfeitingSlot === -1) continue;
      const winner = room.players[forfeitingSlot === 0 ? 1 : 0];
      if (!recordOnlineBattle(room, winner.username, "disconnect")) {
        console.error(`[AUTH] Não foi possível registrar derrota por troca de aparelho na sala ${room.id}.`);
        continue;
      }
      room.surrenderedBy = username;
      room.surrenderReason = "disconnect";
      for (const player of room.players) delete userMatches[player.username];
      room.lastActivity = Date.now();
      markRoomsDirty();
      broadcastRoomState(room.id);
    }
  }

  // Public opponent payload (what the other player is allowed to see)
  const publicOpponent = (slot: PlayerSlot) => ({
    username: slot.username,
    name: slot.name,
    photoUrl: slot.photoUrl,
    team: slot.team,
    profile: slot.profile,
  });

  // Join Matchmaking Queue
  app.post("/api/matchmaking/join", requireActiveMatchSession, (req, res) => {
    const { username, name, photoUrl, team, profile } = req.body;
    if (typeof username !== "string" || !username.trim() || username.trim().length > 100) {
      return res.status(400).json({ error: "Dados inválidos para matchmaking." });
    }

    const cleanUsername = username.trim().toLowerCase();
    const authoritativeTeam = resolveAuthoritativeTeam(team);
    if (!authoritativeTeam) {
      return res.status(400).json({ error: "A equipe deve conter três personagens válidos." });
    }

    const existingMatch = userMatches[cleanUsername];
    if (existingMatch) {
      const existingRoom = activeRooms[existingMatch.roomId];
      if (existingRoom && !existingRoom.surrenderedBy && !existingRoom.winnerUsername) {
        const opponentIndex = existingMatch.myIndex === 0 ? 1 : 0;
        return res.json({
          status: "matched",
          roomId: existingRoom.id,
          myIndex: existingMatch.myIndex,
          seed: existingRoom.seed,
          opponent: publicOpponent(existingRoom.players[opponentIndex]),
        });
      }
      delete userMatches[cleanUsername];
    }

    // Clean up any stale queue entry / match mapping for this user
    const existingIdx = waitingQueue.findIndex(p => p.username === cleanUsername);
    if (existingIdx !== -1) waitingQueue.splice(existingIdx, 1);
    delete userMatches[cleanUsername];

    const me: PlayerSlot = {
      username: cleanUsername,
      name: name || "Shinobi",
      photoUrl: photoUrl || "",
      profile: profile || { username: cleanUsername, name: name || "Shinobi", photoUrl: photoUrl || "" },
      team: authoritativeTeam,
    };

    // Pair with the first different waiting player
    const otherIdx = waitingQueue.findIndex(p => p.username !== cleanUsername);
    if (otherIdx !== -1) {
      const opponent = waitingQueue.splice(otherIdx, 1)[0];
      const roomId = "room_" + Math.random().toString(36).substring(2, 11);
      const seed = Math.floor(Math.random() * 0x7fffffff);

      const oppSlot: PlayerSlot = {
        username: opponent.username,
        name: opponent.name,
        photoUrl: opponent.photoUrl,
        profile: opponent.profile,
        team: opponent.team,
      };

      // opponent = slot 0, joining player = slot 1
      const room: MatchRoom = {
        id: roomId,
        seed,
        players: [oppSlot, me],
        turns: {},
        resolvedTurn: 0,
        emojis: [],
        chatMessages: [],
        lastActivity: Date.now(),
        surrenderedBy: null,
        winnerUsername: null,
        pings: [Date.now(), Date.now()],
        activityAt: [Date.now(), Date.now()],
        phaseDeadline: Date.now() + 60000,
        timeoutStreak: [0, 0],
        surrenderReason: null,
      };

      activeRooms[roomId] = room;
      userMatches[oppSlot.username] = { roomId, myIndex: 0 };
      userMatches[cleanUsername] = { roomId, myIndex: 1 };
      markRoomsDirty();

      // Respond to the joining player (slot 1). The waiting player (slot 0)
      // discovers the match via /api/matchmaking/status polling.
      return res.json({
        status: "matched",
        roomId,
        myIndex: 1,
        seed,
        opponent: publicOpponent(oppSlot),
      });
    }

    // Nobody waiting yet → enqueue
    waitingQueue.push({ ...me, timestamp: Date.now() });
    res.json({ status: "searching" });
  });

  // Get Matchmaking Status (also used to verify a room on reconnection)
  app.get("/api/matchmaking/status", requireActiveMatchSession, (req, res) => {
    const username = (req.query.username as string || "").trim().toLowerCase();
    if (!username) {
      return res.status(400).json({ error: "Username é obrigatório." });
    }

    const match = userMatches[username];
    if (match) {
      const room = activeRooms[match.roomId];
      if (room) {
        // 🧹 Sala rendida não é mais uma partida ativa: devolve idle para o
        // cliente não reconectar/ressuscitar uma partida que já acabou.
        if (room.surrenderedBy || room.winnerUsername) {
          delete userMatches[username];
          return res.json({ status: "idle" });
        }
        const oppIndex = match.myIndex === 0 ? 1 : 0;
        return res.json({
          status: "matched",
          roomId: match.roomId,
          myIndex: match.myIndex,
          seed: room.seed,
          opponent: publicOpponent(room.players[oppIndex]),
        });
      }
    }

    if (waitingQueue.some(p => p.username === username)) {
      return res.json({ status: "searching" });
    }

    res.json({ status: "idle" });
  });

  app.post("/api/match/activity", requireActiveMatchSession, (req, res) => {
    const { roomId, username } = req.body;
    if (typeof roomId !== "string" || typeof username !== "string") {
      return res.status(400).json({ error: "Dados de atividade inválidos." });
    }
    const room = activeRooms[roomId];
    if (!room) return res.status(404).json({ error: "Sala não encontrada ou partida finalizada." });
    const slot = slotOf(room, username.trim().toLowerCase());
    if (slot !== 0 && slot !== 1) return res.status(403).json({ error: "Você não faz parte desta sala." });
    if (room.surrenderedBy || room.winnerUsername) {
      return res.json({ success: true, alreadyFinished: true });
    }
    const now = Date.now();
    if (forfeitIfInactive(room, now)) {
      return res.json({ success: true, alreadyFinished: true });
    }
    if (now - room.activityAt[slot] >= 5000) {
      touchPlayerActivity(room, slot, now);
      markRoomsDirty();
    }
    return res.json({ success: true });
  });

  // Submit Turn Actions
  app.post("/api/match/submit-turn", requireActiveMatchSession, (req, res) => {
    const { roomId, username, actions, turn } = req.body;
    if (!roomId || !username || typeof turn !== "number" || !Array.isArray(actions)) {
      return res.status(400).json({ error: "Dados de turno inválidos." });
    }

    const room = activeRooms[roomId];
    if (!room) {
      return res.status(404).json({ error: "Sala não encontrada ou partida finalizada." });
    }

    const cleanUsername = username.trim().toLowerCase();
    const idx = slotOf(room, cleanUsername);
    if (idx === -1) {
      return res.status(403).json({ error: "Você não faz parte desta sala." });
    }

    const now = Date.now();
    if (forfeitIfInactive(room, now)) {
      return res.json({ success: true, room: lightRoomObject(room), alreadyFinished: true });
    }
    touchPlayerActivity(room, idx, now);
    const submission = submitTurnActions(room, idx, turn, actions);
    if (submission.status === "invalid") {
      return res.status(400).json({ error: submission.message });
    }
    if (submission.status === "conflict") {
      return res.status(409).json({ error: submission.message });
    }
    if (submission.status === "duplicate") {
      return res.json({ success: true, resolvedTurn: room.resolvedTurn, room: lightRoomObject(room), duplicate: true });
    }
    room.timeoutStreak[idx] = 0; // jogou -> zera streak de offline
    // deadline da fase: quando um lado envia, o outro ganha 60s reais (anti-burla refresh)
    {
      const _other = idx === 0 ? 1 : 0;
      const _both = (room.turns[turn] as any)[0] !== null && (room.turns[turn] as any)[1] !== null;
      if (!_both) room.phaseDeadline = Date.now() + 60000;
    }

    // 🌐 AUTORIDADE DE TURNO (v13): assim que os DOIS slots deste turno estão
    // preenchidos, o servidor declara o turno resolvido. resolvedTurn avança em
    // ordem estrita (só de N para N+1) para os clientes seguirem a mesma cadência.
    const slots = room.turns[turn];
    if (Array.isArray(slots) && slots[0] != null && slots[1] != null) {
      // Encadeia caso turnos futuros já estejam completos (chegaram fora de ordem).
      let next = room.resolvedTurn + 1;
      while (room.turns[next] && room.turns[next][0] != null && room.turns[next][1] != null) {
        room.resolvedTurn = next;
        next++;
      }
      room.phaseDeadline = Date.now() + 60000;
    }
    markRoomsDirty();
    // push só para o OPONENTE: quem submeteu já recebe o estado na própria resposta HTTP
    try { broadcastRoomState(roomId, { exclude: cleanUsername }); } catch {}

    res.json({ success: true, resolvedTurn: room.resolvedTurn, room: lightRoomObject(room) });
  });

  // Get Room State (Polling)
  app.get("/api/match/room-state", requireActiveMatchSession, (req, res) => {
    const roomId = req.query.roomId as string;
    if (!roomId) {
      return res.status(400).json({ error: "roomId é obrigatório." });
    }

    const room = activeRooms[roomId];
    if (!room) {
      return res.status(404).json({ error: "Sala não encontrada." });
    }

    // Update ping for the querying player. Also refresh lastActivity so an
    // ACTIVE match (both players polling) is never garbage-collected mid-game
    // — the GC only targets truly abandoned rooms.
    const username = (req.query.username as string || "").trim().toLowerCase();
    const idx = slotOf(room, username);
    if (idx === -1) {
      return res.status(403).json({ error: "Você não faz parte desta sala." });
    }
    room.pings[idx] = Date.now();
    room.lastActivity = Date.now();

    // Disconnection timeout (60s). Background tabs / locked phones suspend the
    // browser timers, so a shorter window produced phantom defeats.
    const now = Date.now();
    if (!room.surrenderedBy) {
      if (now - room.pings[0] > 60000) {
        room.surrenderedBy = room.players[0].username;
        (room as any).surrenderReason = 'disconnect';
        if (!recordOnlineBattle(room, room.players[1].username, 'disconnect')) {
          console.error(`[MATCH] Não foi possível registrar a vitória por desconexão da sala ${room.id}.`);
        }
        markRoomsDirty();
      } else if (now - room.pings[1] > 60000) {
        room.surrenderedBy = room.players[1].username;
        (room as any).surrenderReason = 'disconnect';
        if (!recordOnlineBattle(room, room.players[0].username, 'disconnect')) {
          console.error(`[MATCH] Não foi possível registrar a vitória por desconexão da sala ${room.id}.`);
        }
        markRoomsDirty();
      }
    }

    // turnActions keyed by turn → [actions0, actions1]
    const turnActions: { [turn: number]: (any[] | null)[] } = {};
    const qTurn = parseInt((req.query.turn as string) || '', 10);
    const curTurn = !isNaN(qTurn) && qTurn > 0 ? qTurn : (room.resolvedTurn ?? 0) + 1;
    for (let t = Math.max(1, curTurn - 1); t <= curTurn + 1; t++) if (room.turns[t]) turnActions[t] = room.turns[t];
    if (Object.keys(turnActions).length === 0 && room.turns[curTurn]) turnActions[curTurn] = room.turns[curTurn]; // fallback

    res.json({
      success: true,
      room: {
        id: room.id,
        seed: room.seed,
        players: room.players.map(p => ({ username: p.username, name: p.name, photoUrl: p.photoUrl })), // leve: team só no join/status, economiza 90% banda
        turnActions,
        resolvedTurn: room.resolvedTurn ?? 0,
        stateReports: room.stateReports || {},
        surrenderedBy: room.surrenderedBy || null,
        winnerUsername: room.winnerUsername || null,
        surrenderReason: (room as any).surrenderReason || null,
        phaseDeadline: room.phaseDeadline ?? Date.now() + 60000,
      },
    });
  });

  // 🔄 State Report (sincronia pós-resolução): cliente reporta HP/escudo/morte dos
  // PRÓPRIOS personagens + pool de chakra, por turno. O oponente lê via room-state
  // e adota esses valores para o esquadrão dele (fonte da verdade = dono do time).
  app.post("/api/match/report-state", requireActiveMatchSession, (req: any, res: any) => {
    const { roomId, username, turn, units, chakra } = req.body || {};
    if (typeof roomId !== "string" || typeof username !== "string" ||
      !Number.isSafeInteger(turn) || turn < 1 ||
      !units || typeof units !== "object" || Array.isArray(units) ||
      Object.keys(units).length !== 3 ||
      !["player-0", "player-1", "player-2"].every(id => Object.prototype.hasOwnProperty.call(units, id)) ||
      Object.values(units).some((unit: any) =>
        !unit || typeof unit !== "object" ||
        typeof unit.health !== "number" || !Number.isFinite(unit.health) || unit.health < 0 || unit.health > 1000000 ||
        typeof unit.shield !== "number" || !Number.isFinite(unit.shield) || unit.shield < 0 || unit.shield > 1000000 ||
        typeof unit.isDead !== "boolean"
      )) {
      return res.status(400).json({ error: "Dados de relatório inválidos." });
    }
    const room = activeRooms[roomId];
    if (!room) {
      return res.status(404).json({ error: "Sala não encontrada." });
    }
    const cleanUsername = username.trim().toLowerCase();
    if (slotOf(room, cleanUsername) === -1) {
      return res.status(403).json({ error: "Você não faz parte desta sala." });
    }
    if (!chakra || typeof chakra !== "object" || Array.isArray(chakra) ||
      Object.values(chakra).some(value => typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1000)) {
      return res.status(400).json({ error: "Pool de chakra inválido." });
    }
    if (!room.stateReports) room.stateReports = {};
    // Mantém apenas o relato mais recente por jogador (a atribuição sobrescreve).
    room.stateReports[cleanUsername] = {
      turn,
      units,
      chakra: chakra && typeof chakra === "object" ? chakra : {}
    };
    room.lastActivity = Date.now();
    markRoomsDirty();
    // Render não negocia permessage-deflate → payload enxuto: envia SÓ o relato
    // (evento minúsculo) em vez de um room-state completo a cada report.
    const repUser = cleanUsername;
    try { sendToRoom(roomId, { type: 'report', username: repUser, turn, units, chakra: room.stateReports[repUser] }, { exclude: repUser }); } catch {}
    res.json({ success: true });
  });

  // Declare Surrender / Defeat
  app.post("/api/match/surrender", requireActiveMatchSession, (req, res) => {
    const { roomId, username, reason } = req.body;
    if (!roomId || !username) {
      return res.status(400).json({ error: "roomId e username são obrigatórios." });
    }

    const room = activeRooms[roomId];
    if (!room) {
      return res.status(404).json({ error: "Sala não encontrada." });
    }

    const cleanUsername = username.trim().toLowerCase();
    const surrenderingSlot = slotOf(room, cleanUsername);
    if (surrenderingSlot === -1) {
      return res.status(403).json({ error: "Você não faz parte desta sala." });
    }
    if (room.winnerUsername || room.surrenderedBy) {
      return res.json({ success: true, alreadyFinished: true });
    }

    const surrenderReason = reason === 'disconnect' ? 'disconnect' : 'manual';
    const winner = room.players[surrenderingSlot === 0 ? 1 : 0];
    if (!recordOnlineBattle(room, winner.username, surrenderReason)) {
      return res.status(500).json({ error: "Não foi possível salvar o histórico da batalha." });
    }
    room.surrenderedBy = cleanUsername;
    (room as any).surrenderReason = surrenderReason;
    room.lastActivity = Date.now();
    // 🧹 Limpa o mapeamento usuario→partida dos DOIS jogadores: sem isso,
    // /matchmaking/status continuava devolvendo esta sala como "matched" e a
    // partida rendida "ressuscitava" (voltava pra mesma partida).
    for (const p of room.players) {
      delete userMatches[p.username];
    }
    markRoomsDirty();
    try { broadcastRoomState(roomId); } catch {}

    res.json({ success: true });
  });

  app.post("/api/match/finish", requireActiveMatchSession, (req, res) => {
    const { roomId, username, victory } = req.body;
    if (typeof roomId !== "string" || typeof username !== "string" || typeof victory !== "boolean") {
      return res.status(400).json({ error: "roomId, username e resultado são obrigatórios." });
    }

    const cleanUsername = username.trim().toLowerCase();
    const grantWinnerFragments = (winningRoom: MatchRoom, winnerUsername: string) => {
      const winner = winnerUsername.trim().toLowerCase();
      const winningSlot = slotOf(winningRoom, winner);
      if (winningSlot === -1) return null;
      const users = readJSON<Array<Record<string, any>>>(USERS_FILE, []);
      const profile = users.find(item => item.username?.toLowerCase() === winner);
      if (!profile) return null;
      const processedRooms = Array.isArray(profile.skinFragmentBattleRoomIds)
        ? profile.skinFragmentBattleRoomIds.filter((id: unknown): id is string => typeof id === 'string')
        : [];
      if (!processedRooms.includes(winningRoom.id)) {
        const grant = grantBattleSkinFragments(
          profile,
          winningRoom.players[winningSlot].team.map(character => character.name).filter(Boolean),
          readJSON<unknown[]>(CHARACTERS_FILE, DEFAULT_CHARACTERS),
        );
        Object.assign(profile, grant.profile);
        profile.skinFragmentBattleRoomIds = [...processedRooms.slice(-999), winningRoom.id];
        if (!persistAccountUsers(users)) return null;
      }
      const { password: _password, googleId: _googleId, email: _email, ...publicUser } = profile;
      return publicUser;
    };
    const room = activeRooms[roomId];
    const existing = onlineBattleHistory.get(roomId);
    if (!room) {
      if (existing && existing.players.some(player => player.username === cleanUsername)) {
        return res.json({ success: true, record: existing });
      }
      return res.status(404).json({ error: "Sala não encontrada." });
    }

    const reportingSlot = slotOf(room, cleanUsername);
    if (reportingSlot === -1) {
      return res.status(403).json({ error: "Você não faz parte desta sala." });
    }
    if (existing) {
      const rewardUser = grantWinnerFragments(room, existing.winnerUsername);
      return res.json({ success: true, record: existing, reward: { user: rewardUser } });
    }

    if (room.surrenderedBy) {
      const forfeitingSlot = slotOf(room, room.surrenderedBy);
      if (forfeitingSlot === -1) {
        return res.status(500).json({ error: "O resultado da sala é inválido." });
      }
      const winner = room.players[forfeitingSlot === 0 ? 1 : 0];
      const storedReason = (room as any).surrenderReason;
      const reason: OnlineBattleHistoryRecord['reason'] =
        storedReason === 'disconnect' || storedReason === 'timeout' ? storedReason : 'manual';
      const record = recordOnlineBattle(room, winner.username, reason);
      if (!record) return res.status(500).json({ error: "Não foi possível salvar o histórico da batalha." });
      const rewardUser = grantWinnerFragments(room, record.winnerUsername);
      return res.json({ success: true, record, reward: { user: rewardUser } });
    }

    const winnerUsername = victory
      ? cleanUsername
      : room.players[reportingSlot === 0 ? 1 : 0].username;
    const record = recordOnlineBattle(room, winnerUsername, 'battle');
    if (!record) return res.status(500).json({ error: "Não foi possível salvar o histórico da batalha." });

    room.winnerUsername = record.winnerUsername;
    room.lastActivity = Date.now();
    for (const player of room.players) delete userMatches[player.username];
    markRoomsDirty();
    try { broadcastRoomState(roomId); } catch {}
    const rewardUser = grantWinnerFragments(room, record.winnerUsername);
    res.json({ success: true, record, reward: { user: rewardUser } });
  });

  app.get("/api/user/online-battle-history", (req, res) => {
    const username = String(req.query.username || "").trim().toLowerCase();
    if (!username) {
      return res.status(400).json({ error: "Nome de usuário é obrigatório." });
    }
    const matches = Array.from(onlineBattleHistory.values())
      .filter(record => record.players.some(player => player.username === username))
      .sort((a, b) => Date.parse(b.finishedAt) - Date.parse(a.finishedAt))
      .slice(0, 5);
    res.json({ success: true, matches });
  });

  // Send Battle Emoji Reaction
  app.post("/api/match/emoji", requireActiveMatchSession, (req, res) => {
    const { roomId, username, emoji } = req.body;
    if (!roomId || !username || !emoji) {
      return res.status(400).json({ error: "Dados de reação inválidos." });
    }

    const room = activeRooms[roomId];
    if (!room) {
      return res.status(404).json({ error: "Sala não encontrada." });
    }

    const cleanUsername = username.trim().toLowerCase();
    const emojiIdx = slotOf(room, cleanUsername);
    if (emojiIdx === -1 || typeof emoji !== "string" || emoji.length > 32) {
      return res.status(403).json({ error: "Reação inválida ou usuário fora da sala." });
    }
    const senderName = room.players[emojiIdx].name || room.players[emojiIdx].username;

    room.emojis.push({
      username: cleanUsername,
      senderName,
      emoji,
      timestamp: Date.now()
    });

    // Limit log size to 30
    if (room.emojis.length > 30) {
      room.emojis.shift();
    }
    markRoomsDirty();
    // evento minúsculo em tempo real; autor já renderizou localmente (optimistic)
    try { sendToRoom(roomId, { type: 'emoji', emoji: { username: cleanUsername, senderName, emoji, timestamp: Date.now() } }, { exclude: cleanUsername }); } catch {}

    res.json({ success: true });
  });

  // Receive Emojis
  app.get("/api/match/emojis", requireActiveMatchSession, (req, res) => {
    const roomId = req.query.roomId as string;
    const since = parseInt(req.query.since as string || "0", 10);

    if (!roomId) {
      return res.status(400).json({ error: "roomId é obrigatório." });
    }

    const room = activeRooms[roomId];
    if (!room) {
      return res.status(404).json({ error: "Sala não encontrada." });
    }
    if (slotOf(room, String(req.query.username).trim().toLowerCase()) === -1) {
      return res.status(403).json({ error: "Você não faz parte desta sala." });
    }

    const fresh = room.emojis.filter(e => e.timestamp > since);
    res.json({ success: true, emojis: fresh });
  });

  // Helper to sanitize chat messages (blocks emojis, html, urls, media files)
  function sanitizeChatMessageServer(rawText: string): string {
    if (!rawText) return "";
    let text = String(rawText).trim();
    // Strip HTML/XML tags
    text = text.replace(/<[^>]*>/g, "");
    // Strip Emojis
    text = text.replace(
      /([\u{1F300}-\u{1F9FF}]|[\u{1F600}-\u{1F64F}]|[\u{1F680}-\u{1F6FF}]|[\u{2600}-\u{26FF}]|[\u{2700}-\u{27BF}]|[\u{1F1E6}-\u{1F1FF}]|[\u{1F900}-\u{1F9FF}]|[\u{1F004}]|[\u{1F0CF}]|[\u{1F170}-\u{1F251}]|[\u{2B50}]|[\u{2B55}]|[\u{3030}]|[\u{303D}]|[\u{3297}]|[\u{3299}]|[\u{FE00}-\u{FE0F}])/gu,
      ""
    );
    // Neutralize URLs / links
    const urlPattern = /(https?:\/\/[^\s]+|www\.[^\s]+|[a-zA-Z0-9.-]+\.(com|net|org|io|br|edu|gov|xyz|app|dev)(\/[^\s]*)?)/gi;
    text = text.replace(urlPattern, "[link removido]");
    // Neutralize media file references
    const mediaPattern = /[a-zA-Z0-9_.-]+\.(png|jpg|jpeg|gif|webp|mp4|webm|mov|avi|mkv)/gi;
    text = text.replace(mediaPattern, "[mídia removida]");

    if (text.length > 100) {
      text = text.substring(0, 100);
    }
    return text.trim();
  }

  // Send Battle Chat Message (Transient memory only)
  app.post("/api/match/chat/send", requireActiveMatchSession, (req, res) => {
    const { roomId, username, text, title } = req.body;
    if (!roomId || !username || !text) {
      return res.status(400).json({ error: "Dados inválidos." });
    }

    const room = activeRooms[roomId];
    if (!room) {
      return res.status(404).json({ error: "Sala não encontrada." });
    }

    const cleanText = sanitizeChatMessageServer(text);
    if (!cleanText) {
      return res.status(400).json({ error: "Mensagem inválida. Emojis, mídias e links não são permitidos." });
    }

    const cleanUsername = username.trim().toLowerCase();
    const chatIdx = slotOf(room, cleanUsername);
    if (chatIdx === -1) {
      return res.status(403).json({ error: "Você não faz parte desta sala." });
    }
    const senderName = room.players[chatIdx].name || room.players[chatIdx].username;

    const msg = {
      id: "msg_" + Date.now() + "_" + Math.random().toString(36).substring(2, 7),
      username: cleanUsername,
      senderName,
      senderTitle: title ? sanitizeChatMessageServer(title) : undefined,
      text: cleanText,
      timestamp: Date.now()
    };

    if (!room.chatMessages) {
      room.chatMessages = [];
    }
    room.chatMessages.push(msg);
    if (room.chatMessages.length > 50) {
      room.chatMessages.shift();
    }
    markRoomsDirty();
    // chat vai para TODOS (inclusive autor: cliente calcula isSelf pelo username)
    try { sendToRoom(roomId, { type: 'chat', message: msg }); } catch {}

    res.json({ success: true, message: msg });
  });

  // Receive Battle Chat Messages
  app.get("/api/match/chat/messages", requireActiveMatchSession, (req, res) => {
    const roomId = req.query.roomId as string;
    const since = parseInt(req.query.since as string || "0", 10);

    if (!roomId) {
      return res.status(400).json({ error: "roomId é obrigatório." });
    }

    const room = activeRooms[roomId];
    if (!room) {
      return res.status(404).json({ error: "Sala não encontrada." });
    }
    if (slotOf(room, String(req.query.username).trim().toLowerCase()) === -1) {
      return res.status(403).json({ error: "Você não faz parte desta sala." });
    }

    const msgs = room.chatMessages || [];
    const fresh = msgs.filter(m => m.timestamp > since);
    res.json({ success: true, messages: fresh });
  });

  // Quit/Finish Battle
  app.post("/api/matchmaking/quit", requireActiveMatchSession, (req, res) => {
    const { username, roomId } = req.body;
    const cleanUsername = (username || "").trim().toLowerCase();

    // Remove from matchmaking queue
    const idx = waitingQueue.findIndex(p => p.username === cleanUsername);
    if (idx !== -1) {
      waitingQueue.splice(idx, 1);
    }

    delete userMatches[cleanUsername];

    if (roomId && activeRooms[roomId]) {
      const room = activeRooms[roomId];
      if (slotOf(room, cleanUsername) === -1) {
        return res.status(403).json({ error: "Você não faz parte desta sala." });
      }
      delete activeRooms[roomId];
      // Clean up both players' match mappings
      delete userMatches[room.players[0].username];
      delete userMatches[room.players[1].username];
      markRoomsDirty();
    }

    res.json({ success: true });
  });

  // Server-authoritative turn timeout: se o relogio de 60s estourar, auto-passa com acoes vazias
  setInterval(() => {
    const now2 = Date.now();
    for (const id in activeRooms) {
      const room2 = activeRooms[id];
      if (room2.surrenderedBy) continue;
      if (forfeitIfInactive(room2, now2)) {
        console.log(`[INACTIVITY] Sala ${id} jogador ${room2.surrenderedBy} derrotado após 120s sem atividade.`);
        continue;
      }
      if (!room2.phaseDeadline || now2 <= room2.phaseDeadline) continue;
      // Deadline estourou - descobre de quem eh a vez neste turno/fase
      const curTurn = (room2.resolvedTurn ?? 0) + 1;
      if (!room2.turns[curTurn]) room2.turns[curTurn] = [null, null];
      const slots: any[] = room2.turns[curTurn]!;
      let activeIdx: 0 | 1 | null = null;
      const leaderForTurn = firstSlotForTurn(room2.seed, curTurn);
      if (slots[0] === null && slots[1] === null) {
        activeIdx = leaderForTurn;
      } else if (slots[0] !== null && slots[1] === null) {
        activeIdx = 1;
      } else if (slots[0] === null && slots[1] !== null) {
        activeIdx = 0;
      } else {
        continue; // ambos ja submeteram
      }
      // 🛡️ ANTI-RUNAWAY (v28): só auto-passa se o jogador do slot está REALMENTE
      // fora (ping stale >75s; cliente saudável pinga a cada 25s via WS e mantém ping
      // fresco via room-state/submit/report). Conectado porém lento (aba em segundo
      // plano, reconectando, handoff pendente) ganha carência de +45s em vez de ter o
      // turno roubado — antes o servidor avançava rodadas sozinho a cada 60s mesmo
      // com os DOIS online, e cada avanço disparava som+chakra+"🔄 Turno" no cliente
      // (o "loop de início"). Quem desconecta continua sendo punido: ping congela,
      // fica stale, auto-pass volta a agir e a derrota por 2 turnos acontece.
      const msSincePing = now2 - ((room2.pings as any)?.[activeIdx] || 0);
      if (msSincePing < 75000) {
        room2.phaseDeadline = now2 + 45000;
        continue;
      }
      // Auto-passa com acoes vazias (timeout 60s)
      slots[activeIdx] = [];
      room2.lastActivity = now2;
      // streak de offline: 2 turnos seguidos sem jogar => derrota por falta de conexao
      if (!room2.timeoutStreak) room2.timeoutStreak = [0, 0];
      room2.timeoutStreak[activeIdx]++;
      if (room2.timeoutStreak[activeIdx] >= 2) {
        room2.surrenderedBy = room2.players[activeIdx].username;
        (room2 as any).surrenderReason = 'timeout';
        const timeoutWinner = room2.players[activeIdx === 0 ? 1 : 0];
        if (!recordOnlineBattle(room2, timeoutWinner.username, 'timeout')) {
          console.error(`[MATCH] Não foi possível registrar a vitória por timeout da sala ${room2.id}.`);
        }
        room2.phaseDeadline = now2 + 60000;
        markRoomsDirty();
        try { broadcastRoomState(id); } catch {}
        console.log(`[TIMEOUT] Sala ${id} slot ${activeIdx} DERROTA por 2 turnos offline (timeout)`);
        continue;
      }
      // Se era o ultimo a faltar, resolve o turno
      if (slots[0] !== null && slots[1] !== null) {
        let nxt = (room2.resolvedTurn ?? 0) + 1;
        while (room2.turns[nxt] && (room2.turns[nxt] as any)[0] !== null && (room2.turns[nxt] as any)[1] !== null) {
          room2.resolvedTurn = nxt;
          nxt++;
        }
        room2.phaseDeadline = now2 + 60000;
      } else {
        room2.phaseDeadline = now2 + 60000;
      }
      markRoomsDirty();
      try { broadcastRoomState(id); } catch {}
      console.log(`[TIMEOUT] Sala ${id} turno ${curTurn} slot ${activeIdx} auto-pass por timeout 60s (streak ${room2.timeoutStreak[activeIdx]}/2)`);
    }
  }, 1000);

  // Background Cleanup of Stale Rooms (older than 10 mins; surrendered rooms after 2 mins)
  setInterval(() => {
    let gcChanged = false;
    const now = Date.now();
    for (const id in activeRooms) {
      const room = activeRooms[id];
      const ttl = room.surrenderedBy ? 600000 : 600000; // 10min para rendição também (era 2min) - dá tempo de voltar na aba e ver quem venceu
      if (now - room.lastActivity > ttl) {
        delete userMatches[room.players[0].username];
        delete userMatches[room.players[1].username];
        delete activeRooms[id];
        gcChanged = true;
      }
    }
    if (gcChanged) markRoomsDirty();
  }, 60000);

  // Character Sync API
  app.get("/api/ai-settings", (_req, res) => {
    const settings = readJSON<{ maxEnemyCharacterNumber: number }[]>(
      AI_SETTINGS_FILE,
      [{ maxEnemyCharacterNumber: 69 }],
    );
    res.json({ success: true, settings });
  });

  app.post("/api/ai-settings", (req, res) => {
    const settings = req.body?.settings;
    const limit = settings?.[0]?.maxEnemyCharacterNumber;
    if (!Array.isArray(settings) || settings.length !== 1 ||
        !Number.isSafeInteger(limit) || limit < 3 || limit > 100_000) {
      return res.status(400).json({
        error: "O limite de personagens da IA deve ser um número inteiro entre 3 e 100000.",
      });
    }
    writeJSON(AI_SETTINGS_FILE, [{ maxEnemyCharacterNumber: limit }]);
    res.json({ success: true, message: "Configuração de batalha contra IA salva." });
  });

  app.get("/api/characters", (req, res) => {
    let fileStats: fs.Stats;
    try {
      if (!fs.existsSync(CHARACTERS_FILE)) {
        writeJSON(CHARACTERS_FILE, DEFAULT_CHARACTERS);
        authoritativeCharactersCache = DEFAULT_CHARACTERS;
        authoritativeCharactersCacheFileVersion = null;
        authoritativeCharactersRevision++;
      }
      fileStats = fs.statSync(CHARACTERS_FILE);
    } catch (error) {
      console.error("Error checking the character catalog version:", error);
      return res.status(500).json({ error: "Não foi possível verificar a versão do catálogo de personagens." });
    }
    const characters = getAuthoritativeCharacters(fileStats);
    const etag = `W/"characters-${fileStats.size}-${fileStats.mtimeMs}-${authoritativeCharactersRevision}"`;
    res.setHeader("Cache-Control", "private, no-cache, must-revalidate");
    res.setHeader("ETag", etag);
    if (req.fresh) return res.status(304).end();
    res.json({ success: true, characters });
  });

  app.post("/api/characters", (req, res) => {
    const { characters } = req.body;
    if (!Array.isArray(characters) || characters.length === 0) {
      return res.status(400).json({ error: "Lista de personagens inválida." });
    }

    writeJSON(CHARACTERS_FILE, characters);
    authoritativeCharactersCache = characters;
    authoritativeCharactersCacheFileVersion = null;
    authoritativeCharactersRevision++;
    res.json({ success: true, message: "Personagens atualizados no banco de dados com sucesso!" });
  });

  // Ranks API
  app.get("/api/ranks", (req, res) => {
    const defaultRanks = [
      { id: 'rank_estudante', name: 'Estudante de Academia', requiredXp: 0, color: 'from-slate-500 to-slate-400 border-slate-500/30 text-slate-300' },
      { id: 'rank_genin', name: 'Genin', requiredXp: 1000, color: 'from-emerald-600 to-teal-500 border-emerald-500/30 text-emerald-400' },
      { id: 'rank_chunin', name: 'Chunin', requiredXp: 3500, color: 'from-blue-600 to-cyan-500 border-blue-500/30 text-blue-400' },
      { id: 'rank_jonin', name: 'Jonin', requiredXp: 8500, color: 'from-indigo-600 to-purple-500 border-indigo-500/30 text-indigo-400' },
      { id: 'rank_anbu', name: 'ANBU', requiredXp: 18000, color: 'from-red-600 to-pink-500 border-red-500/30 text-red-400' },
      { id: 'rank_sannin', name: 'Sannin Lendário', requiredXp: 35000, color: 'from-purple-600 to-fuchsia-500 border-purple-500/30 text-purple-300' },
      { id: 'rank_hokage', name: 'Hokage', requiredXp: 60000, color: 'from-orange-600 to-amber-500 border-orange-500/30 text-orange-400' },
      { id: 'rank_lenda', name: 'Lenda Shinobi', requiredXp: 100000, color: 'from-yellow-500 to-amber-300 border-yellow-400/50 text-yellow-300' }
    ];
    const ranks = readJSON<any[]>(RANKS_FILE, defaultRanks);
    res.json({ success: true, ranks });
  });

  app.post("/api/ranks", (req, res) => {
    const { ranks } = req.body;
    if (!Array.isArray(ranks) || ranks.length === 0) {
      return res.status(400).json({ error: "Lista de ranks inválida." });
    }
    writeJSON(RANKS_FILE, ranks);
    res.json({ success: true, message: "Ranks atualizados com sucesso!" });
  });

  // Shop API
  app.get("/api/shop", (req, res) => {
    const defaultShop = [
      { id: 'title-sabio-sannin', name: 'Lenda dos Sannin', category: 'title', description: 'Título exclusivo de prestígio reconhecido por todos os países ninjas.', currency: 'ryos', price: 142500, badge: 'TÍTULO' },
      { id: 'title-akatsuki-renegado', name: 'Akatsuki Renegado', category: 'title', description: 'Título para aqueles que trilham o caminho da névoa e das sombras.', currency: 'gems', price: 3750, badge: 'TÍTULO' },
      { id: 'title-mestre-taijutsu', name: 'Mestre dos Oito Portões', category: 'title', description: 'Título honroso concedido a guerreiros que dominam a força do Taijutsu.', currency: 'ryos', price: 97500, badge: 'TÍTULO' },
      { id: 'title-deus-shinobi', name: 'Deus dos Shinobis', category: 'title', description: 'O mais alto título do mundo ninja, gravado nos monumentos da arena.', currency: 'gems', price: 6750, badge: 'MÍTICO' },
      { id: 'skin-naruto-sage', name: 'Naruto Modo Sábio', category: 'skin', characterName: 'Naruto Uzumaki', description: 'Visual lendário de Naruto vestindo a capa vermelha do Modo Sábio de Senjutsu.', currency: 'gems', price: 8250, skinImageUrl: 'https://images.unsplash.com/photo-1578632767115-351597cf2477?w=800&auto=format&fit=crop&q=80', badge: 'LENDÁRIO' },
      { id: 'skin-sasuke-hebi', name: 'Sasuke Traje Hebi', category: 'skin', characterName: 'Sasuke Uchiha', description: 'Visual de Sasuke durante a formação do esquadrão Hebi na caça a Itachi.', currency: 'ryos', price: 330000, skinImageUrl: 'https://images.unsplash.com/photo-1534447677768-be436bb09401?w=800&auto=format&fit=crop&q=80', badge: 'RARO' },
      { id: 'skin-kakashi-anbu', name: 'Kakashi Capitão ANBU', category: 'skin', characterName: 'Kakashi Hatake', description: 'Traje operacional sombrio das Forças Especiais ANBU de Konoha.', currency: 'gems', price: 6000, skinImageUrl: 'https://images.unsplash.com/photo-1563089145-599997674d42?w=800&auto=format&fit=crop&q=80', badge: 'ANBU' },
      { id: 'frame-chama-vontade', name: 'Fogo da Vontade', category: 'frame', description: 'Moldura reluzente inspirada no fogo e determinação dos ninjas de Konoha.', currency: 'ryos', price: 67500, frameStyle: 'border-amber-500 shadow-[0_0_15px_rgba(245,158,11,0.5)] bg-gradient-to-tr from-amber-500 to-red-500', badge: 'POPULAR' },
      { id: 'frame-sharingan-crimson', name: 'Sharingan Carmesim', category: 'frame', description: 'Moldura com áurea rubra misteriosa inspirada no lendário Dōjutsu do Clã Uchiha.', currency: 'gems', price: 3300, frameStyle: 'border-red-600 shadow-[0_0_20px_rgba(220,38,38,0.7)] bg-gradient-to-tr from-red-600 to-rose-950', badge: 'LENDÁRIO' },
      { id: 'frame-anbu-operativo', name: 'Operativo ANBU', category: 'frame', description: 'Moldura prateada elegante reservada para ninjas das forças especiais de esquadrão.', currency: 'ryos', price: 105000, frameStyle: 'border-slate-300 shadow-[0_0_15px_rgba(203,213,225,0.5)] bg-gradient-to-tr from-slate-200 to-slate-500', badge: 'ANBU' },
      { id: 'bundle-ryos-p', name: 'Bolsa de Moedas', category: 'bundle', description: 'Bolsa contendo 1.000 moedas para desbloqueios e compras na loja.', currency: 'gems', price: 2700, bundleGrant: { type: 'ryos', amount: 1000 }, badge: 'PACOTE' },
      { id: 'bundle-ryos-g', name: 'Baú do Tesouro Ninja', category: 'bundle', description: 'Grande baú com 3.000 moedas para expansão rápida do seu império ninja.', currency: 'gems', price: 7200, bundleGrant: { type: 'ryos', amount: 3000 }, badge: 'OFERTA' }
    ];
    const items = readJSON<any[]>(SHOP_FILE, defaultShop);
    res.json({ success: true, items });
  });

  app.post("/api/shop", (req, res) => {
    const { items } = req.body;
    if (!Array.isArray(items)) {
      return res.status(400).json({ error: "Lista de itens da loja inválida." });
    }
    writeJSON(SHOP_FILE, items);
    res.json({ success: true, message: "Loja atualizada no servidor com sucesso!" });
  });

  app.get("/api/shop/tab-order", (req, res) => {
    const order = readJSON<unknown>(SHOP_TAB_ORDER_FILE, DEFAULT_SHOP_TAB_ORDER);
    res.json({ success: true, order: isValidShopTabOrder(order) ? order : DEFAULT_SHOP_TAB_ORDER });
  });

  app.post("/api/shop/tab-order", (req, res) => {
    const { order } = req.body;
    if (!isValidShopTabOrder(order)) {
      return res.status(400).json({ error: "Ordem das abas da loja inválida." });
    }
    writeJSON(SHOP_TAB_ORDER_FILE, order);
    res.json({ success: true, message: "Ordem das abas da loja atualizada." });
  });

  app.get("/api/shop/theme", (req, res) => {
    const theme = readJSON<unknown>(SHOP_THEME_FILE, DEFAULT_SHOP_THEME);
    res.json({ success: true, theme: isShopThemeId(theme) ? theme : DEFAULT_SHOP_THEME });
  });

  app.post("/api/shop/theme", (req, res) => {
    const { theme } = req.body;
    if (!isShopThemeId(theme)) {
      return res.status(400).json({ error: "Tema visual da loja inválido." });
    }
    writeJSON(SHOP_THEME_FILE, theme);
    res.json({ success: true, message: "Tema visual da loja atualizado." });
  });

  // Events API
  app.get("/api/events", (req, res) => {
    const defaultEvents = [
      {
        id: 'guerra-ninja-1',
        title: '4ª Grande Guerra Shinobi',
        subtitle: 'Evento de Batalha Global de Aliança',
        description: 'A Aliança Shinobi precisa da sua força no campo de batalha! Participe das batalhas da Arena, vença com seus ninjas e ajude a proteger o mundo ninja contra a ameaça dos Edo Tensei.',
        bannerUrl: 'https://images.unsplash.com/photo-1578632767115-351597cf2477?w=800&auto=format&fit=crop&q=80',
        badge: 'EVENTO PRINCIPAL',
        timeLeft: '4 dias 18 horas',
        featured: true,
        objectives: [
          { id: 'gn1-obj1', description: 'Vença 3 partidas na Arena Tática', current: 2, target: 3, rewardType: 'ryos', rewardValue: 500, rewardLabel: '500 moedas' },
          { id: 'gn1-obj2', description: 'Cause 1.500 de dano total em combate', current: 1250, target: 1500, rewardType: 'gems', rewardValue: 50, rewardLabel: '50 Ryos' },
          { id: 'gn1-obj3', description: 'Use habilidades de Ninjutsu 15 vezes', current: 15, target: 15, rewardType: 'title', rewardValue: 'Herói da Aliança', rewardLabel: 'Título: "Herói da Aliança"' },
          { id: 'gn1-obj4', description: 'Complete 5 Missões Ninja no Quadro de Missões', current: 3, target: 5, rewardType: 'frame', rewardValue: 'Guerra Shinobi', rewardLabel: 'Moldura Exclusiva "Guerra Shinobi"' }
        ]
      },
      {
        id: 'festival-folha-2026',
        title: 'Festival da Folha - Konoha',
        subtitle: 'Comemoração de Outono',
        description: 'Celebre a paz em Konohagakure! Ganhe bônus de moedas ao jogar partidas diárias e complete desafios de suporte e cura.',
        bannerUrl: 'https://images.unsplash.com/photo-1528164344705-47542687990d?w=800&auto=format&fit=crop&q=80',
        badge: 'FESTIVAL',
        timeLeft: '11 dias',
        featured: false,
        objectives: [
          { id: 'ff-obj1', description: 'Recupere 800 de Vida acumulados em batalhas', current: 800, target: 800, rewardType: 'ryos', rewardValue: 300, rewardLabel: '300 moedas' },
          { id: 'ff-obj2', description: 'Monte um esquadrão completo de ninjas da Folha', current: 1, target: 1, rewardType: 'gems', rewardValue: 30, rewardLabel: '30 Ryos' }
        ]
      },
      {
        id: 'invasao-akatsuki',
        title: 'Ameaça Vermelha: Caça às Bestas',
        subtitle: 'Desafio Semanal Akatsuki',
        description: 'Membros da Akatsuki foram avistados nas fronteiras do País do Fogo. Conclua combates usando invulnerabilidade e contra-ataque!',
        bannerUrl: 'https://images.unsplash.com/photo-1563089145-599997674d42?w=800&auto=format&fit=crop&q=80',
        badge: 'DESAFIO ESPECIAL',
        timeLeft: '2 dias 05 horas',
        featured: false,
        objectives: [
          { id: 'ak-obj1', description: 'Aplique Atordoamento ou Silêncio 5 vezes em inimigos', current: 5, target: 5, rewardType: 'title', rewardValue: 'Caçador de Renegados', rewardLabel: 'Título: "Caçador de Renegados"' },
          { id: 'ak-obj2', description: 'Gere 600 de Escudo acumulados', current: 420, target: 600, rewardType: 'gems', rewardValue: 40, rewardLabel: '40 Ryos' }
        ]
      }
    ];
    const events = withUchihaEvent(readJSON<any[]>(EVENTS_FILE, defaultEvents));
    res.json({ success: true, events });
  });

  app.post("/api/events/claim", requireActiveMatchSession, (req, res) => {
    const username = typeof req.body?.username === "string" ? req.body.username.trim().toLowerCase() : "";
    const objectiveId = typeof req.body?.objectiveId === "string" ? req.body.objectiveId : "";
    const configuredEvent = withUchihaEvent(readJSON<NinjaEvent[]>(EVENTS_FILE, []))
      .find(event => event.id === UCHIHA_EVENT_ID) || UCHIHA_EVENT;
    const objective = configuredEvent.objectives.find(item => item.id === objectiveId);
    if (!username || username === "convidado" || !objective) {
      return res.status(400).json({ error: "Conta e objetivo válidos são necessários para resgatar." });
    }
    const users = readJSON<Array<Record<string, any>>>(USERS_FILE, []);
    const profile = users.find(item => item.username === username);
    if (!profile) return res.status(404).json({ error: "Usuário não encontrado." });

    const claimedIds = Array.isArray(profile.claimedEventRewardIds)
      ? profile.claimedEventRewardIds.filter((id: unknown): id is string => typeof id === "string")
      : [];
    if (claimedIds.includes(objectiveId)) {
      const { password: _password, googleId: _googleId, email: _email, ...publicUser } = profile;
      return res.json({
        success: true,
        alreadyClaimed: true,
        user: publicUser,
        reward: profile.eventRewardClaims?.[objectiveId] || null,
      });
    }

    const progress = profile.eventProgress && typeof profile.eventProgress === "object"
      ? profile.eventProgress as TrackedEventProgress
      : {};
    if (Number(progress[UCHIHA_EVENT_ID]?.[objectiveId] || 0) < objective.target) {
      return res.status(409).json({ error: "Conclua o objetivo em uma batalha antes de resgatar o prêmio." });
    }

    const reward = chooseUchihaEventReward(
      objectiveId,
      () => randomBytes(4).readUInt32BE(0) / 0x1_0000_0000,
      configuredEvent,
    );
    if (!reward || !Number.isSafeInteger(reward.value) || reward.value < 1) {
      return res.status(500).json({ error: "O prêmio aleatório deste objetivo está inválido." });
    }
    if (reward.type === "ryos") {
      profile.ryos = Math.max(0, Number(profile.ryos ?? 1000) || 0) + reward.value;
    } else {
      profile.gems = Math.max(0, Number(profile.gems ?? 100) || 0) + reward.value;
    }
    profile.claimedEventRewardIds = [...claimedIds.slice(-255), objectiveId];
    profile.eventRewardClaims = { ...(profile.eventRewardClaims || {}), [objectiveId]: reward };
    if (!persistAccountUsers(users)) {
      return res.status(500).json({ error: "Não foi possível salvar o resgate do prêmio." });
    }
    const { password: _password, googleId: _googleId, email: _email, ...publicUser } = profile;
    return res.json({ success: true, user: publicUser, reward });
  });

  app.post("/api/events", (req, res) => {
    const { events } = req.body;
    if (!Array.isArray(events)) {
      return res.status(400).json({ error: "Lista de eventos inválida." });
    }
    writeJSON(EVENTS_FILE, events);
    res.json({ success: true, message: "Eventos atualizados no servidor com sucesso!" });
  });

  // Banners API
  app.get("/api/banners", (req, res) => {
    const defaultBanners = [
      { id: 'banner-fogo-vontade', name: 'Fogo da Vontade', description: 'Chamas ardentes da vontade de fogo de Konoha.', imageUrl: 'https://images.unsplash.com/photo-1579546929518-9e396f3cc809?q=80&w=1200&auto=format&fit=crop', badge: 'DESBLOQUEADO' },
      { id: 'banner-nevoa-sangrenta', name: 'Névoa Sangrenta', description: 'Névoa mística e densa da Vila Oculta da Névoa.', imageUrl: 'https://images.unsplash.com/photo-1518709268805-4e9042af9f23?q=80&w=1200&auto=format&fit=crop', badge: 'MISSÃO' },
      { id: 'banner-noite-akatsuki', name: 'Noite Akatsuki', description: 'Céu estrelado noturno com atmosfera dos Renegados.', imageUrl: 'https://images.unsplash.com/photo-1534447677768-be436bb09401?q=80&w=1200&auto=format&fit=crop', badge: 'LENDÁRIO' },
      { id: 'banner-vale-fim', name: 'Vale do Fim', description: 'Cenário épico do confronto lendário no Vale do Fim.', imageUrl: 'https://images.unsplash.com/photo-1507525428034-b723cf961d3e?q=80&w=1200&auto=format&fit=crop', badge: 'ÉPICO' }
    ];
    const banners = readJSON<any[]>(BANNERS_FILE, defaultBanners);
    res.json({ success: true, banners });
  });

  app.post("/api/banners", (req, res) => {
    const { banners } = req.body;
    if (!Array.isArray(banners)) {
      return res.status(400).json({ error: "Lista de banners inválida." });
    }
    writeJSON(BANNERS_FILE, banners);
    res.json({ success: true, message: "Banners atualizados no servidor com sucesso!" });
  });

  // Frames API
  app.get("/api/frames", (req, res) => {
    const defaultFrames = [
      { id: 'frame-guerra-png', name: 'Moldura Guerra Shinobi (PNG)', description: 'Moldura dourada com selos ninjas dourados e brilho de batalha.', imageUrl: 'https://images.unsplash.com/photo-1579783902614-a3fb3927b675?w=300&auto=format&fit=crop&q=80', badge: 'GUERRA' },
      { id: 'frame-akatsuki-png', name: 'Moldura Nuvens da Akatsuki (PNG)', description: 'Borda com nuvens vermelhas estilizadas da Akatsuki.', imageUrl: 'https://images.unsplash.com/photo-1563089145-599997674d42?w=300&auto=format&fit=crop&q=80', badge: 'AKATSUKI' },
      { id: 'frame-folha-png', name: 'Moldura Símbolo da Folha (PNG)', description: 'Moldura folhada verde com o símbolo da Vila Oculta da Folha.', imageUrl: 'https://images.unsplash.com/photo-1518709268805-4e9042af9f23?w=300&auto=format&fit=crop&q=80', badge: 'KONOHA' }
    ];
    const frames = readJSON<any[]>(FRAMES_FILE, defaultFrames);
    res.json({ success: true, frames });
  });

  app.post("/api/frames", (req, res) => {
    const { frames } = req.body;
    if (!Array.isArray(frames)) {
      return res.status(400).json({ error: "Lista de molduras inválida." });
    }
    writeJSON(FRAMES_FILE, frames);
    res.json({ success: true, message: "Molduras atualizadas no servidor com sucesso!" });
  });

  // Ninja Cards API (figuras colecionáveis, sem poder de combate)
  app.get("/api/cards", (req, res) => {
    const cards = readJSON<any[]>(CARDS_FILE, []);
    res.json({ success: true, cards });
  });

  app.post("/api/cards", (req, res) => {
    const { cards } = req.body;
    if (!Array.isArray(cards)) {
      return res.status(400).json({ error: "Lista de cards inválida." });
    }
    writeJSON(CARDS_FILE, cards);
    res.json({ success: true, message: "Cards atualizados no servidor com sucesso!" });
  });

  app.get("/api/cards/roulette-settings", (_req, res) => {
    const chances = readJSON<unknown>(CARD_ROULETTE_SETTINGS_FILE, CARD_ROULETTE_CHANCES);
    const cost = readJSON<unknown>(CARD_ROULETTE_COST_FILE, CARD_ROULETTE_COST);
    res.json({
      success: true,
      chances: isValidCardRouletteChances(chances) ? chances : CARD_ROULETTE_CHANCES,
      cost: isValidCardRouletteCost(cost) ? cost : CARD_ROULETTE_COST,
    });
  });

  app.post("/api/cards/roulette-settings", (req, res) => {
    const chances = req.body?.chances;
    const cost = req.body?.cost;
    const hasChances = chances !== undefined;
    const hasCost = cost !== undefined;
    if (!hasChances && !hasCost) {
      return res.status(400).json({ error: "Nenhuma configuração da roleta foi informada." });
    }
    if (hasChances && !isValidCardRouletteChances(chances)) {
      return res.status(400).json({ error: "As chances de todas as raridades devem somar 100%." });
    }
    if (hasCost && !isValidCardRouletteCost(cost)) {
      return res.status(400).json({ error: "O custo da roleta deve ser um número inteiro igual ou maior que zero." });
    }
    if (hasChances && !persistJsonFile(CARD_ROULETTE_SETTINGS_FILE, chances)) {
      return res.status(500).json({ error: "Não foi possível salvar as chances da roleta." });
    }
    if (hasCost && !persistJsonFile(CARD_ROULETTE_COST_FILE, cost)) {
      return res.status(500).json({ error: "Não foi possível salvar o custo da roleta." });
    }
    return res.json({ success: true });
  });

  app.get("/api/cards/roulette-cost", (_req, res) => {
    const configuredCost = readJSON<unknown>(CARD_ROULETTE_COST_FILE, CARD_ROULETTE_COST);
    res.json({
      success: true,
      cost: isValidCardRouletteCost(configuredCost) ? configuredCost : CARD_ROULETTE_COST,
    });
  });

  app.post("/api/cards/roulette-cost", (req, res) => {
    const cost = req.body?.cost;
    if (!isValidCardRouletteCost(cost)) {
      return res.status(400).json({ error: "O custo da roleta deve ser um número inteiro igual ou maior que zero." });
    }
    if (!persistJsonFile(CARD_ROULETTE_COST_FILE, cost)) {
      return res.status(500).json({ error: "Não foi possível salvar o custo da roleta." });
    }
    return res.json({ success: true });
  });

  app.post("/api/cards/roulette/draw", requireActiveMatchSession, (req, res) => {
    const username = typeof req.body?.username === "string" ? req.body.username.trim().toLowerCase() : "";
    if (!username || username === "convidado") {
      return res.status(403).json({ error: "Entre em uma conta para usar a roleta." });
    }
    const users = readJSON<any[]>(USERS_FILE, []);
    const user = users.find(profile => profile.username?.trim().toLowerCase() === username);
    if (!user) return res.status(404).json({ error: "Usuário não encontrado." });

    const configuredCost = readJSON<unknown>(CARD_ROULETTE_COST_FILE, CARD_ROULETTE_COST);
    const rouletteCost = isValidCardRouletteCost(configuredCost) ? configuredCost : CARD_ROULETTE_COST;
    const ryos = Number.isSafeInteger(user.ryos) && user.ryos >= 0 ? user.ryos : 1500;
    if (ryos < rouletteCost) {
      return res.status(409).json({ error: "Você não tem moedas suficientes para girar a roleta." });
    }

    const configuredCards = readJSON<any[]>(CARDS_FILE, []);
    const cards = configuredCards.length > 0 ? configuredCards : buildDefaultCards();
    const configuredChances = readJSON<unknown>(CARD_ROULETTE_SETTINGS_FILE, CARD_ROULETTE_CHANCES);
    const chances = isValidCardRouletteChances(configuredChances)
      ? configuredChances
      : CARD_ROULETTE_CHANCES;
    let card;
    try {
      const randomBytesValue = randomBytes(8);
      card = drawCardRoulette(
        cards,
        randomBytesValue.readUInt32BE(0) / 0x1_0000_0000,
        randomBytesValue.readUInt32BE(4) / 0x1_0000_0000,
        chances,
      );
    } catch (error) {
      return res.status(503).json({
        error: error instanceof Error ? error.message : "Não foi possível realizar o sorteio.",
      });
    }

    user.ryos = ryos - rouletteCost;
    const collectedCardIds = Array.isArray(user.collectedCardIds)
      ? user.collectedCardIds.filter((id: unknown): id is string => typeof id === "string")
      : [];
    const isDuplicate = collectedCardIds.includes(card.id);
    user.collectedCardIds = [...collectedCardIds, card.id];
    writeJSON(USERS_FILE, users);

    const { password: _password, googleId: _googleId, email: _email, ...publicUser } = user;
    res.json({ success: true, card, user: publicUser, isDuplicate });
  });

  app.post("/api/reward-roulette/draw", requireActiveMatchSession, (req, res) => {
    const username = typeof req.body?.username === "string" ? req.body.username.trim().toLowerCase() : "";
    const spins = req.body?.spins;
    if (!username || username === "convidado") {
      return res.status(403).json({ error: "Entre em uma conta para usar a roleta." });
    }
    if (!Number.isSafeInteger(spins) || ![1, REWARD_ROULETTE_MAX_SPINS].includes(spins)) {
      return res.status(400).json({ error: "Escolha 1 ou 10 giros." });
    }

    const users = readJSON<any[]>(USERS_FILE, []);
    const user = users.find(profile => profile.username?.trim().toLowerCase() === username);
    if (!user) return res.status(404).json({ error: "Usuário não encontrado." });

    const configuredCards = readJSON<NinjaCard[]>(CARDS_FILE, []);
    const configuredBanners = readJSON<CustomBannerItem[]>(BANNERS_FILE, []);
    const prizePool = buildRewardRoulettePool(
      getAuthoritativeCharacters(),
      configuredCards.length > 0 ? configuredCards : buildDefaultCards(),
      configuredBanners.length > 0 ? configuredBanners : DEFAULT_CUSTOM_BANNERS,
    );
    if (prizePool.length === 0) {
      return res.status(503).json({ error: "Não há recompensas cadastradas para a roleta." });
    }

    const currentRyos = Number.isSafeInteger(user.ryos) && user.ryos >= 0 ? user.ryos : 1500;
    const cost = spins * REWARD_ROULETTE_COST;
    if (currentRyos < cost) {
      return res.status(409).json({ error: "Você não tem Ryos suficientes para girar a roleta." });
    }

    user.ryos = currentRyos - cost;
    const randomValues = randomBytes(spins * 8);
    const draws: RewardRouletteDraw[] = [];
    try {
      for (let index = 0; index < spins; index++) {
        draws.push(drawRewardRouletteSpin(
          user,
          prizePool,
          randomValues.readUInt32BE(index * 8) / 0x1_0000_0000,
          randomValues.readUInt32BE(index * 8 + 4) / 0x1_0000_0000,
        ));
      }
    } catch (error) {
      return res.status(409).json({
        error: error instanceof Error ? error.message : "Não foi possível aplicar as recompensas.",
      });
    }

    appendRewardRouletteHistory(
      user,
      draws,
      randomBytes(16).toString("hex"),
    );
    if (!persistAccountUsers(users)) {
      return res.status(500).json({ error: "Não foi possível salvar as recompensas da roleta." });
    }
    const { password: _password, googleId: _googleId, email: _email, ...publicUser } = user;
    return res.json({ success: true, cost, draws, user: publicUser });
  });

  app.get("/api/reward-roulette/history", requireActiveMatchSession, (req, res) => {
    const username = typeof req.query.username === "string" ? req.query.username.trim().toLowerCase() : "";
    const users = readJSON<any[]>(USERS_FILE, []);
    const user = users.find(profile => profile.username?.trim().toLowerCase() === username);
    if (!user) return res.status(404).json({ error: "Usuário não encontrado." });
    const history = Array.isArray(user.rewardRouletteHistory)
      ? user.rewardRouletteHistory
      : [];
    res.setHeader("Cache-Control", "no-store");
    return res.json({ success: true, history });
  });

  app.post("/api/skins/fragments/pack", requireActiveMatchSession, (req, res) => {
    const username = typeof req.body?.username === "string" ? req.body.username.trim().toLowerCase() : "";
    if (!username || username === "convidado") {
      return res.status(403).json({ error: "Entre na sua conta para abrir o pacote de fragmentos." });
    }

    const users = readJSON<any[]>(USERS_FILE, []);
    const user = users.find(profile => profile.username?.trim().toLowerCase() === username);
    if (!user) return res.status(404).json({ error: "Usuário não encontrado." });

    const characters = readJSON<unknown[]>(CHARACTERS_FILE, DEFAULT_CHARACTERS);
    const skinCatalog = getSkinFragmentCatalog(characters);
    if (skinCatalog.length === 0) {
      return res.status(503).json({ error: "Não há skins disponíveis para este pacote." });
    }

    const ryos = Number.isSafeInteger(user.ryos) && user.ryos >= 0 ? user.ryos : 1500;
    if (ryos < SKIN_FRAGMENT_PACK_COST) {
      return res.status(409).json({ error: "Você não tem moedas suficientes para comprar este pacote." });
    }

    const fragments = user.skinFragments && typeof user.skinFragments === "object"
      ? user.skinFragments as Record<string, unknown>
      : {};
    const unlockedSkins = Array.isArray(user.unlockedSkins)
      ? user.unlockedSkins.filter((id: unknown): id is string => typeof id === "string")
      : [];
    const eligibleSkins = skinCatalog.filter(skin =>
      !unlockedSkins.includes(skin.id) &&
      !(Number.isSafeInteger(fragments[skin.id]) && Number(fragments[skin.id]) >= SKIN_FRAGMENT_UNLOCK_TARGET),
    );
    if (eligibleSkins.length === 0) {
      return res.status(409).json({ error: "Você já desbloqueou todas as skins disponíveis." });
    }

    const randomValues = randomBytes(8);
    const skin = eligibleSkins[randomValues.readUInt32BE(0) % eligibleSkins.length];
    const rolledQuantity = rollSkinFragmentQuantity(randomValues.readUInt32BE(4) / 0x1_0000_0000);
    const previousCount = Number.isSafeInteger(fragments[skin.id])
      ? Math.max(0, Number(fragments[skin.id]))
      : 0;
    const fragmentsAdded = rolledQuantity;
    const fragmentCount = addSkinFragments(previousCount, fragmentsAdded);
    const skinUnlocked = fragmentCount >= SKIN_FRAGMENT_UNLOCK_TARGET;
    const updatedUser = {
      ...user,
      ryos: ryos - SKIN_FRAGMENT_PACK_COST,
      skinFragments: { ...fragments, [skin.id]: fragmentCount },
      unlockedSkins: skinUnlocked && !unlockedSkins.includes(skin.id)
        ? [...unlockedSkins, skin.id]
        : unlockedSkins,
    };
    users[users.indexOf(user)] = updatedUser;
    if (!persistAccountUsers(users)) {
      return res.status(500).json({ error: "Não foi possível salvar a compra do pacote." });
    }

    const { password: _password, googleId: _googleId, email: _email, ...publicUser } = updatedUser;
    return res.json({
      success: true,
      skin: { id: skin.id, name: skin.name, characterName: skin.characterName },
      fragmentsAdded,
      fragmentCount,
      unlocked: skinUnlocked,
      user: publicUser,
    });
  });

  // Card Packs API
  app.get("/api/cards/packs", (req, res) => {
    const packs = readJSON<any[]>(CARD_PACKS_FILE, []);
    res.json({ success: true, packs });
  });

  app.post("/api/cards/packs", (req, res) => {
    const { packs } = req.body;
    if (!Array.isArray(packs)) {
      return res.status(400).json({ error: "Lista de pacotes inválida." });
    }
    writeJSON(CARD_PACKS_FILE, packs);
    res.json({ success: true, message: "Pacotes atualizados no servidor com sucesso!" });
  });

  // Quests API
  app.get("/api/recurring-quest-settings", (_req, res) => {
    const fallback = getDefaultRecurringQuestSettings();
    const saved = readJSON<unknown>(RECURRING_QUEST_SETTINGS_FILE, fallback);
    res.json({ success: true, settings: isValidRecurringQuestSettings(saved) ? saved : fallback });
  });

  app.post("/api/recurring-quest-settings", (req, res) => {
    const settings = req.body?.settings;
    if (!isValidRecurringQuestSettings(settings)) {
      return res.status(400).json({ error: "Configuração de recompensas recorrentes inválida." });
    }
    if (!persistJsonFile(RECURRING_QUEST_SETTINGS_FILE, settings)) {
      return res.status(500).json({ error: "Não foi possível salvar as recompensas recorrentes." });
    }
    return res.json({ success: true, message: "Recompensas recorrentes salvas." });
  });

  app.post("/api/quests/recurring-chest/claim", requireActiveMatchSession, (req, res) => {
    const username = typeof req.body?.username === "string" ? req.body.username.trim().toLowerCase() : "";
    const period = req.body?.period === "daily" || req.body?.period === "weekly" ? req.body.period : null;
    const tierNumber = req.body?.tier;
    if (!username || username === "convidado" || !period || !Number.isInteger(tierNumber)) {
      return res.status(400).json({ error: "Conta e baú válidos são necessários para resgatar." });
    }

    const recurringSettings = readJSON<RecurringQuestSettings>(RECURRING_QUEST_SETTINGS_FILE, getDefaultRecurringQuestSettings());
    const chest = getRecurringChestTiers(period, recurringSettings).find(item => item.tier === tierNumber);
    if (!chest) return res.status(404).json({ error: "Baú não encontrado." });
    const users = readJSON<Array<Record<string, unknown>>>(USERS_FILE, []);
    const profile = users.find(item => item.username === username);
    if (!profile) return res.status(404).json({ error: "Usuário não encontrado." });

    const claimId = getRecurringChestClaimId(period, chest.tier);
    const claimedIds = Array.isArray(profile.claimedRecurringChestIds)
      ? profile.claimedRecurringChestIds.filter((id): id is string => typeof id === "string")
      : [];
    if (claimedIds.includes(claimId)) {
      const { password: _password, googleId: _googleId, email: _email, ...publicUser } = profile;
      return res.json({ success: true, alreadyClaimed: true, user: publicUser, grantedRewards: [] });
    }

    const savedProgress = profile.questProgress && typeof profile.questProgress === "object"
      ? profile.questProgress as Record<string, Array<{ id: string; currentValue: number }>>
      : {};
    const points = calculateRecurringPoints(period, getCurrentRecurringQuests(new Date(), recurringSettings), savedProgress);
    if (!isRecurringChestUnlocked(period, chest.tier, points, claimedIds)) {
      return res.status(409).json({ error: "Conclua missões e abra o baú anterior para continuar." });
    }

    const snapshot: QuestRewardSnapshot = { ryos: 0, gems: 0, items: [] };
    try {
      const cardPackRewards = chest.rewards.filter(reward => reward.type === "card_pack");
      const regularRewards = chest.rewards.filter(reward => reward.type !== "card_pack");
      questRewardCurrencyTotals(regularRewards, claimId);
      const catalog = readJSON<NinjaCard[]>(CARDS_FILE, []);
      const configuredCards = catalog.length > 0 ? catalog : buildDefaultCards();
      const configuredChances = readJSON<unknown>(CARD_ROULETTE_SETTINGS_FILE, CARD_ROULETTE_CHANCES);
      const chances = isValidCardRouletteChances(configuredChances) ? configuredChances : CARD_ROULETTE_CHANCES;
      const rouletteCards = redeemCardPackRewards(
        profile,
        cardPackRewards,
        configuredCards,
        chances,
        () => randomBytes(4).readUInt32BE(0) / 0x1_0000_0000,
      );
      const grantedRewards = [...grantQuestRewards(profile, regularRewards, snapshot), ...cardPackRewards];
      profile.claimedRecurringChestIds = [...claimedIds.slice(-255), claimId];
      if (!persistAccountUsers(users)) {
        return res.status(500).json({ error: "Não foi possível salvar o resgate do baú." });
      }
      const { password: _password, googleId: _googleId, email: _email, ...publicUser } = profile;
      return res.json({ success: true, user: publicUser, grantedRewards, rouletteCards });
    } catch (error) {
      console.error("[QUESTS] Falha ao conceder baú recorrente:", error);
      return res.status(409).json({ error: "Não foi possível validar a recompensa deste baú." });
    }
  });

  app.post("/api/quests/claim", requireActiveMatchSession, (req, res) => {
    const username = typeof req.body?.username === "string" ? req.body.username.trim().toLowerCase() : "";
    const questId = typeof req.body?.questId === "string" ? req.body.questId : "";
    if (!username || username === "convidado" || !questId || questId.length > 160) {
      return res.status(400).json({ error: "Conta e missão válidas são necessárias para resgatar a recompensa." });
    }

    const recurringSettings = readJSON<RecurringQuestSettings>(RECURRING_QUEST_SETTINGS_FILE, getDefaultRecurringQuestSettings());
    const quests = [...readJSON<Quest[]>(QUESTS_FILE, []), ...getCurrentRecurringQuests(new Date(), recurringSettings)];
    const quest = quests.find(item => item.id === questId);
    if (!quest || !Array.isArray(quest.goals) || !Array.isArray(quest.rewards)) {
      return res.status(404).json({ error: "Missão não encontrada." });
    }

    const users = readJSON<Array<Record<string, unknown>>>(USERS_FILE, []);
    const profile = users.find(item => item.username === username);
    if (!profile) return res.status(404).json({ error: "Usuário não encontrado." });
    const completedQuestIds = Array.isArray(profile.completedQuestIds)
      ? profile.completedQuestIds.filter((id): id is string => typeof id === "string")
      : [];
    if (completedQuestIds.includes(questId)) {
      const { password: _password, googleId: _googleId, email: _email, ...publicUser } = profile;
      return res.json({ success: true, alreadyClaimed: true, user: publicUser, grantedRewards: [] });
    }

    const savedProgress = profile.questProgress && typeof profile.questProgress === "object"
      ? profile.questProgress as Record<string, Array<{ id: string; currentValue: number }>>
      : {};
    const savedGoals = new Map((savedProgress[questId] || []).map(goal => [goal.id, goal]));
    if (!quest.goals.length || !quest.goals.every(goal =>
      Number(savedGoals.get(goal.id)?.currentValue) >= Number(goal.targetValue),
    )) {
      return res.status(409).json({ error: "Conclua todos os objetivos em partidas online ou contra IA antes de resgatar." });
    }

    if (Array.isArray(quest.requiredQuestIds) &&
        !quest.requiredQuestIds.every(id => completedQuestIds.includes(id))) {
      return res.status(409).json({ error: "Conclua as missões anteriores antes de resgatar esta recompensa." });
    }

    const ranks = readJSON<Array<{ name: string; requiredXp: number }>>(RANKS_FILE, []);
    const sortedRanks = ranks.filter(rank =>
      !!rank && typeof rank.name === "string" && typeof rank.requiredXp === "number",
    ).sort((left, right) => left.requiredXp - right.requiredXp);
    const requiredRank = resolveQuestRequiredRank(quest.minRank, sortedRanks);
    const xp = Math.max(0, Number(profile.xp) || 0);
    const currentRank = sortedRanks.slice().reverse().find(rank => xp >= rank.requiredXp);
    if (requiredRank && (!currentRank || currentRank.requiredXp < requiredRank.requiredXp)) {
      return res.status(409).json({ error: "Seu rank ainda não permite resgatar esta missão." });
    }

    const snapshots = profile.questRewardSnapshots && typeof profile.questRewardSnapshots === "object"
      ? profile.questRewardSnapshots as Record<string, Partial<QuestRewardSnapshot>>
      : {};
    const cardPackRewards = quest.rewards.filter(reward => reward.type === "card_pack");
    const regularRewards = quest.rewards.filter(reward => reward.type !== "card_pack");
    try {
      questRewardCurrencyTotals(regularRewards, quest.id);
    } catch (error) {
      console.error("[QUESTS] Recompensa inválida no resgate:", error);
      return res.status(409).json({ error: "A missão contém uma recompensa inválida." });
    }
    const snapshot: QuestRewardSnapshot = { ryos: 0, gems: 0, items: [] };
    let grantedRewards: QuestReward[];
    let rouletteCards: NinjaCard[];
    try {
      const configuredCards = readJSON<NinjaCard[]>(CARDS_FILE, []);
      const cards = configuredCards.length > 0 ? configuredCards : buildDefaultCards();
      const configuredChances = readJSON<unknown>(CARD_ROULETTE_SETTINGS_FILE, CARD_ROULETTE_CHANCES);
      const chances = isValidCardRouletteChances(configuredChances) ? configuredChances : CARD_ROULETTE_CHANCES;
      rouletteCards = redeemCardPackRewards(
        profile,
        cardPackRewards,
        cards,
        chances,
        () => randomBytes(4).readUInt32BE(0) / 0x1_0000_0000,
      );
      grantedRewards = [...grantQuestRewards(profile, regularRewards, snapshot), ...cardPackRewards];
    } catch (error) {
      console.error("[QUESTS] Falha ao conceder recompensa de missão:", error);
      return res.status(409).json({ error: "Não foi possível validar as recompensas desta missão." });
    }
    profile.completedQuestIds = [...completedQuestIds, questId];
    profile.questRewardSnapshots = { ...snapshots, [questId]: snapshot };
    if (!persistAccountUsers(users)) {
      return res.status(500).json({ error: "Não foi possível salvar o resgate da recompensa." });
    }

    const { password: _password, googleId: _googleId, email: _email, ...publicUser } = profile;
    return res.json({ success: true, user: publicUser, grantedRewards, rouletteCards });
  });

  app.post("/api/quests/ai-progress", requireActiveMatchSession, (req, res) => {
    const username = typeof req.body?.username === "string" ? req.body.username.trim().toLowerCase() : "";
    const battleId = typeof req.body?.battleId === "string" ? req.body.battleId : "";
    const stats = sanitizeQuestBattleStats(req.body?.stats);
    if (!username || username === "convidado" ||
        !/^[a-zA-Z0-9_-]{8,128}$/.test(battleId) || typeof req.body?.victory !== "boolean" || !stats) {
      return res.status(400).json({ error: "Dados inválidos para registrar a missão contra IA." });
    }

    const recurringSettings = readJSON<RecurringQuestSettings>(RECURRING_QUEST_SETTINGS_FILE, getDefaultRecurringQuestSettings());
    const quests = [...readJSON<Quest[]>(QUESTS_FILE, []), ...getCurrentRecurringQuests(new Date(), recurringSettings)];
    const eligibleQuests = quests.filter(quest =>
      !!quest && typeof quest.id === "string" && Array.isArray(quest.goals) && quest.goals.length > 0,
    );
    const users = readJSON<Array<Record<string, any>>>(USERS_FILE, []);
    const profile = users.find(item => item.username === username);
    if (!profile) return res.status(404).json({ error: "Usuário não encontrado." });

    const processedBattleIds = Array.isArray(profile.questAiBattleIds)
      ? profile.questAiBattleIds.filter((id: unknown): id is string => typeof id === "string")
      : [];
    if (processedBattleIds.includes(battleId)) {
      const { password: _password, googleId: _googleId, email: _email, ...publicUser } = profile;
      return res.json({ success: true, alreadyProcessed: true, user: publicUser });
    }

    const completedQuestIds: string[] = Array.isArray(profile.completedQuestIds) ? profile.completedQuestIds : [];
    const ranks = readJSON<Array<{ name: string; requiredXp: number }>>(RANKS_FILE, []);
    const sortedRanks = ranks.slice().sort((left, right) => left.requiredXp - right.requiredXp);
    const xp = Math.max(0, Number(profile.xp) || 0);
    const currentRank = sortedRanks.slice().reverse().find(rank => xp >= rank.requiredXp);

    const savedProgress = profile.questProgress && typeof profile.questProgress === "object"
      ? profile.questProgress as Record<string, Array<{ id: string; currentValue: number; currentStreak?: number }>>
      : {};
    const completed = new Set(completedQuestIds);
    const progressedQuestIds: string[] = [];
    const updatedProgress = { ...savedProgress };
    for (const quest of eligibleQuests) {
      if (completed.has(quest.id) ||
          Array.isArray(quest.requiredQuestIds) && !quest.requiredQuestIds.every(id => completed.has(id))) continue;
      const requiredRank = resolveQuestRequiredRank(quest.minRank, sortedRanks);
      if (requiredRank && (!currentRank || currentRank.requiredXp < requiredRank.requiredXp)) continue;

      const oldGoals = new Map((savedProgress[quest.id] || []).map(goal => [goal.id, goal]));
      const updatedGoals = quest.goals.map(goal => {
        const previous = oldGoals.get(goal.id);
        const result = evaluateAuthoritativeQuestGoal({
          ...goal,
          currentValue: Math.max(0, Math.min(goal.targetValue, Number(previous?.currentValue) || 0)),
          currentStreak: Math.max(0, Number(previous?.currentStreak) || 0),
        }, req.body.victory, stats);
        return { id: goal.id, currentValue: result.nextValue, currentStreak: result.nextStreak };
      });
      updatedProgress[quest.id] = updatedGoals;
      if (updatedGoals.some(goal => {
        const previous = oldGoals.get(goal.id);
        return goal.currentValue !== Number(previous?.currentValue || 0) ||
          goal.currentStreak !== Number(previous?.currentStreak || 0);
      })) progressedQuestIds.push(quest.id);
    }
    profile.questProgress = updatedProgress;
    const savedEventProgress = profile.eventProgress && typeof profile.eventProgress === "object"
      ? profile.eventProgress as TrackedEventProgress
      : {};
    const configuredEvent = withUchihaEvent(readJSON<NinjaEvent[]>(EVENTS_FILE, []))
      .find(event => event.id === UCHIHA_EVENT_ID) || UCHIHA_EVENT;
    profile.eventProgress = updateTrackedEventProgress(savedEventProgress, stats, req.body.victory, configuredEvent);
    const fragmentRewards = req.body.victory
      ? grantBattleSkinFragments(
          profile,
          stats.playerTeamCharacters.map(character => character.name),
          readJSON<unknown[]>(CHARACTERS_FILE, DEFAULT_CHARACTERS),
        )
      : null;
    if (fragmentRewards) Object.assign(profile, fragmentRewards.profile);
    profile.questAiBattleIds = [...processedBattleIds.slice(-999), battleId];
    if (!persistAccountUsers(users)) {
      return res.status(500).json({ error: "Não foi possível salvar o progresso da missão contra IA." });
    }
    const { password: _password, googleId: _googleId, email: _email, ...publicUser } = profile;
    return res.json({ success: true, progressedQuestIds, fragmentRewards: fragmentRewards?.rewards || [], user: publicUser });
  });

  app.get("/api/quests", (req, res) => {
    // Default seed quests if the file is empty or missing
    const defaultQuests = [
      {
        id: "q1",
        title: "Caminho do Shinobi",
        desc: "Dê seus primeiros passos como um estudante. Vença 3 batalhas seguidas usando Uzumaki Naruto ou Uchiha Sasuke sem sofrer derrotas.",
        coverUrl: "https://raw.githubusercontent.com/naruto-unison/naruto-unison/master/static/img/ninja/naruto-uzumaki/portrait.jpg",
        minRank: "Estudante de Academia",
        requiredQuestIds: [],
        goals: [
          {
            id: "g1_1",
            type: "win_consecutive_battles_with_chars",
            targetCharacters: ["Uzumaki Naruto", "Uchiha Sasuke"],
            targetValue: 3,
            currentValue: 0,
            consecutive: true,
            currentStreak: 0
          }
        ],
        rewards: [
          { type: "title", value: "Estudante Determinado" },
          { type: "unlock_character", "value": "Yuki Haku" }
        ],
        completed: false
      },
      {
        id: "q2",
        title: "Os Espelhos de Gelo",
        desc: "Aprenda a controlar o jutsu secreto de linhagem de Yuki Haku. Conclua os Espelhos Demoníacos de Haku e garanta vitórias.",
        coverUrl: "https://raw.githubusercontent.com/naruto-unison/naruto-unison/master/static/img/ninja/haku/portrait.jpg",
        minRank: "Genin",
        requiredQuestIds: ["q1"],
        goals: [
          {
            id: "g2_1",
            type: "use_skill",
            targetSkill: "Demonic Mirroring Ice Crystals",
            targetValue: 3,
            currentValue: 0,
            singleMatch: false
          },
          {
            id: "g2_2",
            type: "win_battles_with_chars",
            targetCharacters: ["Yuki Haku"],
            targetValue: 5,
            currentValue: 0
          }
        ],
        rewards: [
          { type: "title", value: "Gênio do Gelo" },
          { type: "unlock_character", value: "Momochi Zabuza" }
        ],
        completed: false
      },
      {
        id: "q3",
        title: "Demônio do Nevoeiro",
        desc: "Ganhe batalhas usando a temível dupla Haku, Zabuza e Kakashi na mesma partida para reviver o combate na ponte.",
        coverUrl: "https://raw.githubusercontent.com/naruto-unison/naruto-unison/master/static/img/ninja/zabuza/portrait.jpg",
        minRank: "Chunin",
        requiredQuestIds: ["q2"],
        goals: [
          {
            id: "g3_1",
            type: "win_battles_with_chars",
            targetCharacters: ["Yuki Haku", "Momochi Zabuza", "Kakashi Hatake"],
            targetValue: 15,
            currentValue: 0
          }
        ],
        rewards: [
          { type: "title", value: "Lenda da Névoa" }
        ],
        completed: false
      },
      {
        id: "q4",
        title: "O Treinamento de Jiraiya",
        desc: "Mostre o poder de sua persistência. Finalize um inimigo com Rasengan e recupere 150 pontos de vida no total.",
        coverUrl: "https://raw.githubusercontent.com/naruto-unison/naruto-unison/master/static/img/ninja/naruto-uzumaki/portrait.jpg",
        minRank: "Jonin",
        requiredQuestIds: [],
        goals: [
          {
            id: "g4_1",
            type: "kill_with_skill",
            targetSkill: "Rasengan",
            targetValue: 1,
            currentValue: 0
          },
          {
            id: "g4_2",
            type: "heal",
            targetValue: 150,
            currentValue: 0,
            singleMatch: false
          }
        ],
        rewards: [
          { type: "title", value: "Herói de Konoha" }
        ],
        completed: false
      },
      {
        id: "q5",
        title: "Defesa Absoluta de Areia",
        desc: "Gaara controla a areia para criar defesas impenetráveis. Gere 1000 de escudo no total e stune um inimigo 5 vezes.",
        coverUrl: "https://raw.githubusercontent.com/naruto-unison/naruto-unison/master/static/img/ninja/gaara/portrait.jpg",
        minRank: "ANBU",
        requiredQuestIds: [],
        goals: [
          {
            id: "g5_1",
            type: "shield",
            targetValue: 1000,
            currentValue: 0,
            singleMatch: false
          },
          {
            id: "g5_2",
            type: "stun_enemy",
            targetValue: 5,
            currentValue: 0,
            singleMatch: false
          }
        ],
        rewards: [
          { type: "title", value: "Escudo Impenetrável" }
        ],
        completed: false
      },
      {
        id: "q6",
        title: "Desafio Final: O Despertar do Hokage",
        desc: "Mostre a vontade do fogo. Absorva um total de 20.000 de dano e inflija um total de 20.000 de dano nas batalhas.",
        coverUrl: "https://raw.githubusercontent.com/naruto-unison/naruto-unison/master/static/img/ninja/naruto-uzumaki/portrait.jpg",
        minRank: "Hokage",
        requiredQuestIds: [],
        goals: [
          {
            id: "g6_1",
            type: "damage_received",
            targetValue: 20000,
            currentValue: 0,
            singleMatch: false
          },
          {
            id: "g6_2",
            type: "damage_dealt",
            targetValue: 20000,
            currentValue: 0,
            singleMatch: false
          }
        ],
        rewards: [
          { type: "title", value: "Hokage Lendário" }
        ],
        completed: false
      }
    ];

    const quests = readJSON<any[]>(QUESTS_FILE, defaultQuests);
    const recurringSettings = readJSON<RecurringQuestSettings>(RECURRING_QUEST_SETTINGS_FILE, getDefaultRecurringQuestSettings());
    const allQuests = req.query.includeRecurring === "true"
      ? [...quests, ...getCurrentRecurringQuests(new Date(), recurringSettings)]
      : quests;
    res.json({ success: true, quests: allQuests });
  });

  app.post("/api/quests", (req, res) => {
    const { quests } = req.body;
    if (!Array.isArray(quests)) {
      return res.status(400).json({ error: "Lista de missões inválida." });
    }

    const previousQuests = readJSON<QuestDefinition[]>(QUESTS_FILE, []);
    let reconciliationBaseline: QuestDefinition[];
    try {
      reconciliationBaseline = loadQuestRewardBaseline(previousQuests);
    } catch (error) {
      console.error("[QUESTS] Falha ao carregar o histórico base de recompensas:", error);
      return res.status(500).json({ error: "Não foi possível verificar o histórico das recompensas de missão." });
    }
    if (!persistQuestRewardBaseline(reconciliationBaseline)) {
      return res.status(500).json({ error: "Não foi possível preparar a reconciliação das recompensas de missão." });
    }
    if (!persistJsonFile(QUESTS_FILE, quests)) {
      return res.status(500).json({ error: "Não foi possível salvar as missões no servidor." });
    }
    try {
      const updatedQuests = validQuestDefinitions(quests);
      reconcileLegacyQuestRewards(reconciliationBaseline, updatedQuests);
      if (!persistQuestRewardBaseline(updatedQuests)) {
        throw new Error("Não foi possível atualizar o histórico base após reconciliar as contas.");
      }
    } catch (error) {
      console.error("[QUESTS] Falha ao criar mensagens de manutenção:", error);
      return res.status(500).json({
        error: "As missões foram salvas, mas não foi possível preparar todas as mensagens de manutenção. Salve novamente para tentar de novo.",
      });
    }
    res.json({ success: true, message: "Missões atualizadas com sucesso!" });
  });

  app.get("/api/quests/maintenance-inbox", requireActiveMatchSession, (req, res) => {
    const username = String(req.query.username || "").trim().toLowerCase();
    if (username === "convidado") return res.json({ success: true, messages: [] });
    const users = readJSON<Array<Record<string, unknown>>>(USERS_FILE, []);
    const profile = users.find(user => user.username === username);
    if (!profile) return res.status(404).json({ error: "Usuário não encontrado." });
    const messages = Array.isArray(profile.questMaintenanceInbox)
      ? profile.questMaintenanceInbox
      : [];
    res.json({ success: true, messages });
  });

  app.post("/api/admin/mail/send", (req, res) => {
    const adminUsername = String(req.get("X-Account-Username") || "").trim().toLowerCase();
    const adminSession = String(req.get("X-Account-Session") || "");
    if (adminUsername !== "2" || !hasActiveAccountSession(adminUsername, adminSession)) {
      return res.status(403).json({ error: "Apenas o administrador autorizado pode enviar mensagens." });
    }

    const sendToAll = req.body?.sendToAll === true;
    const targetId = typeof req.body?.targetId === "string"
      ? req.body.targetId.trim().toLowerCase()
      : "";
    const subject = typeof req.body?.subject === "string" ? req.body.subject.trim() : "";
    const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
    const rewards = req.body?.rewards;
    if ((!sendToAll && (!targetId || targetId.length > 80 || targetId === "convidado")) ||
        !subject || subject.length > 120 || !message || message.length > 2000 ||
        !Array.isArray(rewards) || rewards.length > 8 ||
          !rewards.every(isQuestMaintenanceReward) ||
          rewards.filter((reward: QuestReward) => reward.type === "card_pack")
            .reduce((total: number, reward: QuestReward) => total + (cardPackRewardQuantity(reward.value) || 0), 0) > CARD_PACK_REWARD_MAX) {
      return res.status(400).json({ error: "Destinatário, mensagem ou recompensas inválidos." });
    }

    const users = readJSON<Array<Record<string, unknown>>>(USERS_FILE, []);
    const recipients = sendToAll
      ? users.filter(user => typeof user.username === "string" &&
        user.username.trim().toLowerCase() !== "convidado")
      : users.filter(user => typeof user.username === "string" &&
        user.username.trim().toLowerCase() === targetId);
    if (!recipients.length) return res.status(404).json({ error: "Nenhuma conta destinatária foi encontrada." });

    const createdAt = new Date().toISOString();
    for (const recipient of recipients) {
      const inbox = Array.isArray(recipient.questMaintenanceInbox)
        ? recipient.questMaintenanceInbox as QuestMaintenanceMail[]
        : [];
      inbox.push({
        id: randomBytes(16).toString("hex"),
        questId: "admin-message",
        subject,
        message,
        createdAt,
        rewards: rewards as QuestReward[],
      });
      recipient.questMaintenanceInbox = inbox;
    }
    if (!persistAccountUsers(users)) {
      return res.status(500).json({ error: "Não foi possível salvar as mensagens." });
    }
    return res.json({ success: true, sentCount: recipients.length });
  });

  app.post("/api/quests/maintenance-inbox/claim", requireActiveMatchSession, (req, res) => {
    const username = String(req.body?.username || "").trim().toLowerCase();
    const mailId = typeof req.body?.mailId === "string" ? req.body.mailId : "";
    if (username === "convidado" || !mailId || mailId.length > 128) {
      return res.status(400).json({ error: "Mensagem inválida para resgate." });
    }
    const users = readJSON<Array<Record<string, unknown>>>(USERS_FILE, []);
    const profile = users.find(user => user.username === username);
    if (!profile) return res.status(404).json({ error: "Usuário não encontrado." });
    const inbox = Array.isArray(profile.questMaintenanceInbox)
      ? profile.questMaintenanceInbox as QuestMaintenanceMail[]
      : [];
    const mail = inbox.find(item => item?.id === mailId);
    if (!mail) return res.status(404).json({ error: "Mensagem não encontrada." });
    if (mail.claimedAt) {
      const { password: _password, googleId: _googleId, email: _email, ...publicUser } = profile;
      const storedCardIds = Array.isArray(mail.claimedRouletteCardIds) ? mail.claimedRouletteCardIds : [];
      const configuredCards = readJSON<NinjaCard[]>(CARDS_FILE, []);
      const cards = configuredCards.length > 0 ? configuredCards : buildDefaultCards();
      const rouletteCards = storedCardIds
        .map(id => cards.find(card => card.id === id))
        .filter((card): card is NinjaCard => !!card);
      return res.json({ success: true, alreadyClaimed: true, user: publicUser, rouletteCards });
    }
    if (!Array.isArray(mail.rewards) || !mail.rewards.every(isQuestMaintenanceReward)) {
      return res.status(409).json({ error: "A mensagem contém recompensas inválidas e não pode ser resgatada." });
    }

    const cardPackRewards = mail.rewards.filter(reward => reward.type === "card_pack");
    const regularRewards = mail.rewards.filter(reward => reward.type !== "card_pack");
    const configuredCards = readJSON<NinjaCard[]>(CARDS_FILE, []);
    const cards = configuredCards.length > 0 ? configuredCards : buildDefaultCards();
    const configuredChances = readJSON<unknown>(CARD_ROULETTE_SETTINGS_FILE, CARD_ROULETTE_CHANCES);
    const chances = isValidCardRouletteChances(configuredChances)
      ? configuredChances
      : CARD_ROULETTE_CHANCES;
    let rouletteCards: NinjaCard[];
    try {
      rouletteCards = redeemCardPackRewards(
        profile,
        cardPackRewards,
        cards,
        chances,
        () => randomBytes(4).readUInt32BE(0) / 0x1_0000_0000,
      );
    } catch (error) {
      return res.status(409).json({
        error: error instanceof Error ? error.message : "Não foi possível abrir os pacotes.",
      });
    }
    const grantedRewards = [
      ...grantQuestMaintenanceRewards(profile, regularRewards),
      ...cardPackRewards,
    ];
    mail.claimedRouletteCardIds = rouletteCards.map(card => card.id);
    mail.claimedAt = new Date().toISOString();
    profile.questMaintenanceInbox = inbox;
    if (!persistAccountUsers(users)) {
      return res.status(500).json({ error: "Não foi possível salvar o resgate da mensagem." });
    }
    const { password: _password, googleId: _googleId, email: _email, ...publicUser } = profile;
    res.json({ success: true, user: publicUser, grantedRewards, rouletteCards });
  });

  // Environment Full Configuration Export/Import API
  app.get("/api/config/export", (req, res) => {
    const characters = readJSON<any[]>(CHARACTERS_FILE, []);
    const quests = readJSON<any[]>(QUESTS_FILE, []);
    const shop = readJSON<any[]>(SHOP_FILE, []);
    const shopTabOrder = readJSON<unknown>(SHOP_TAB_ORDER_FILE, DEFAULT_SHOP_TAB_ORDER);
    const shopTheme = readJSON<unknown>(SHOP_THEME_FILE, DEFAULT_SHOP_THEME);
    const events = readJSON<any[]>(EVENTS_FILE, []);
    const ranks = readJSON<any[]>(RANKS_FILE, []);
    const banners = readJSON<any[]>(BANNERS_FILE, []);
    const frames = readJSON<any[]>(FRAMES_FILE, []);
    const cards = readJSON<any[]>(CARDS_FILE, []);
    const cardPacks = readJSON<any[]>(CARD_PACKS_FILE, []);
    const aiSettings = readJSON<{ maxEnemyCharacterNumber: number }[]>(
      AI_SETTINGS_FILE,
      [{ maxEnemyCharacterNumber: 69 }],
    );
    const cardRouletteChances = readJSON<unknown>(
      CARD_ROULETTE_SETTINGS_FILE,
      CARD_ROULETTE_CHANCES,
    );
    const cardRouletteCost = readJSON<unknown>(CARD_ROULETTE_COST_FILE, CARD_ROULETTE_COST);

    const configBackup = {
      appName: "Naruto Unison Combat",
      exportDate: new Date().toISOString(),
      characters,
      quests,
      shop,
      shopTabOrder: isValidShopTabOrder(shopTabOrder) ? shopTabOrder : DEFAULT_SHOP_TAB_ORDER,
      shopTheme: isShopThemeId(shopTheme) ? shopTheme : DEFAULT_SHOP_THEME,
      events,
      ranks,
      banners,
      frames,
      cards,
      cardPacks,
      recurringQuestSettings: readJSON<unknown>(RECURRING_QUEST_SETTINGS_FILE, getDefaultRecurringQuestSettings()),
      aiSettings,
      cardRouletteChances: isValidCardRouletteChances(cardRouletteChances)
        ? cardRouletteChances
        : CARD_ROULETTE_CHANCES,
      cardRouletteCost: isValidCardRouletteCost(cardRouletteCost)
        ? cardRouletteCost
        : CARD_ROULETTE_COST,
    };

    res.setHeader("Content-Type", "application/json");
    res.setHeader("Content-Disposition", `attachment; filename="naruto-config-backup-${Date.now()}.json"`);
    res.json(configBackup);
  });

  app.post("/api/config/import", (req, res) => {
    const data = req.body;
    if (!data || typeof data !== "object") {
      return res.status(400).json({ error: "Arquivo de configuração JSON inválido." });
    }
    if ((Array.isArray(data.characters) && data.characters.length === 0) ||
        (Array.isArray(data.ranks) && data.ranks.length === 0)) {
      return res.status(400).json({ error: "O catálogo de personagens e a lista de ranks não podem ficar vazios." });
    }
    if (data.cardRouletteChances !== undefined &&
        !isValidCardRouletteChances(data.cardRouletteChances)) {
      return res.status(400).json({ error: "Configuração de chances da roleta inválida." });
    }
    if (data.cardRouletteCost !== undefined &&
        !isValidCardRouletteCost(data.cardRouletteCost)) {
      return res.status(400).json({ error: "Configuração do custo da roleta inválida." });
    }
    if (data.shopTabOrder !== undefined && !isValidShopTabOrder(data.shopTabOrder)) {
      return res.status(400).json({ error: "Ordem das abas da loja inválida." });
    }
    if (data.shopTheme !== undefined && !isShopThemeId(data.shopTheme)) {
      return res.status(400).json({ error: "Tema visual da loja inválido." });
    }

    let countDetails: string[] = [];
    let reconciliationBaseline: QuestDefinition[] | null = null;
    if (Array.isArray(data.quests)) {
      const previousQuests = readJSON<QuestDefinition[]>(QUESTS_FILE, []);
      try {
        reconciliationBaseline = loadQuestRewardBaseline(previousQuests);
      } catch (error) {
        console.error("[CONFIG] Falha ao carregar o histórico base de recompensas:", error);
        return res.status(500).json({ error: "Não foi possível verificar o histórico das recompensas de missão." });
      }
      if (!persistQuestRewardBaseline(reconciliationBaseline)) {
        return res.status(500).json({ error: "Não foi possível preparar a reconciliação das recompensas de missão." });
      }
    }

    if (Array.isArray(data.characters)) {
      writeJSON(CHARACTERS_FILE, data.characters);
      authoritativeCharactersCache = data.characters;
      authoritativeCharactersCacheFileVersion = null;
      authoritativeCharactersRevision++;
      countDetails.push(`${data.characters.length} Personagens`);
    }
    if (Array.isArray(data.quests)) {
      if (!persistJsonFile(QUESTS_FILE, data.quests)) {
        return res.status(500).json({ error: "Não foi possível salvar as missões importadas." });
      }
      try {
        const updatedQuests = validQuestDefinitions(data.quests);
        reconcileLegacyQuestRewards(reconciliationBaseline || [], updatedQuests);
        if (!persistQuestRewardBaseline(updatedQuests)) {
          throw new Error("Não foi possível atualizar o histórico base após reconciliar as contas.");
        }
      } catch (error) {
        console.error("[CONFIG] Falha ao preparar mensagens de manutenção de missão:", error);
        return res.status(500).json({
          error: "As missões foram importadas, mas não foi possível preparar todas as mensagens de manutenção. Importe novamente para tentar de novo.",
        });
      }
      countDetails.push(`${data.quests.length} Missões`);
    }
    if (Array.isArray(data.shop)) {
      writeJSON(SHOP_FILE, data.shop);
      countDetails.push(`${data.shop.length} Itens da Loja`);
    }
    if (data.shopTabOrder !== undefined) {
      writeJSON(SHOP_TAB_ORDER_FILE, data.shopTabOrder);
      countDetails.push("Ordem das abas da loja");
    }
    if (data.shopTheme !== undefined) {
      writeJSON(SHOP_THEME_FILE, data.shopTheme);
      countDetails.push("Tema visual da loja");
    }
    if (Array.isArray(data.events)) {
      writeJSON(EVENTS_FILE, data.events);
      countDetails.push(`${data.events.length} Eventos`);
    }
    if (Array.isArray(data.ranks)) {
      writeJSON(RANKS_FILE, data.ranks);
      countDetails.push(`${data.ranks.length} Ranks/XP`);
    }
    if (Array.isArray(data.banners)) {
      writeJSON(BANNERS_FILE, data.banners);
      countDetails.push(`${data.banners.length} Banners`);
    }
    if (Array.isArray(data.frames)) {
      writeJSON(FRAMES_FILE, data.frames);
      countDetails.push(`${data.frames.length} Molduras`);
    }
    if (Array.isArray(data.cards)) {
      writeJSON(CARDS_FILE, data.cards);
      countDetails.push(`${data.cards.length} Cards`);
    }
    if (Array.isArray(data.cardPacks)) {
      writeJSON(CARD_PACKS_FILE, data.cardPacks);
      countDetails.push(`${data.cardPacks.length} Pacotes de Cards`);
    }
    if (data.recurringQuestSettings !== undefined) {
      if (!isValidRecurringQuestSettings(data.recurringQuestSettings)) {
        return res.status(400).json({ error: "Configuração de recompensas recorrentes inválida." });
      }
      if (!persistJsonFile(RECURRING_QUEST_SETTINGS_FILE, data.recurringQuestSettings)) {
        return res.status(500).json({ error: "Não foi possível salvar as recompensas recorrentes importadas." });
      }
      countDetails.push("Recompensas recorrentes");
    }
    if (data.cardRouletteChances !== undefined) {
      if (!persistJsonFile(CARD_ROULETTE_SETTINGS_FILE, data.cardRouletteChances)) {
        return res.status(500).json({ error: "Não foi possível salvar as chances da roleta importadas." });
      }
      countDetails.push("Chances da roleta");
    }
    if (data.cardRouletteCost !== undefined) {
      if (!persistJsonFile(CARD_ROULETTE_COST_FILE, data.cardRouletteCost)) {
        return res.status(500).json({ error: "Não foi possível salvar o custo da roleta importado." });
      }
      countDetails.push("Custo da roleta");
    }
    if (Array.isArray(data.aiSettings)) {
      const limit = data.aiSettings[0]?.maxEnemyCharacterNumber;
      if (data.aiSettings.length !== 1 || !Number.isSafeInteger(limit) || limit < 3 || limit > 100_000) {
        return res.status(400).json({ error: "Configuração de batalha contra IA inválida." });
      }
      writeJSON(AI_SETTINGS_FILE, data.aiSettings);
      countDetails.push("Configuração de batalha contra IA");
    }

    if (countDetails.length === 0) {
      return res.status(400).json({ error: "Nenhum dado de configuração válido encontrado no arquivo JSON." });
    }

    res.json({
      success: true,
      message: `Configurações importadas e sincronizadas no servidor com sucesso! (${countDetails.join(", ")})`
    });
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  const httpServer = http.createServer(app);
  const wss = new WebSocketServer({
    server: httpServer,
    path: "/ws",
    maxPayload: 64 * 1024,
    perMessageDeflate: false,
  });

  wss.on("connection", (ws, req) => {
    let joinedRoomId: string | null = null;
    let joinedUsername: string | null = null;
    let joinedSessionToken: string | null = null;
    ws.on("message", (data) => {
      try {
        const msg = JSON.parse(data.toString());
        if (msg.type === "join" && msg.roomId && msg.username) {
          const requestedRoomId = String(msg.roomId);
          const requestedUsername = String(msg.username).trim().toLowerCase();
          const room = activeRooms[requestedRoomId];
          if (!room || slotOf(room, requestedUsername) === -1 ||
            !hasActiveAccountSession(requestedUsername, msg.sessionToken)) {
            ws.send(JSON.stringify({ type: "error", error: "Sessão inválida ou usuário fora da sala." }));
            ws.close(1008, "Unauthorized match socket");
            return;
          }

          if (joinedRoomId && roomSockets.has(joinedRoomId)) {
            roomSockets.get(joinedRoomId)!.delete(ws);
            if (roomSockets.get(joinedRoomId)!.size === 0) roomSockets.delete(joinedRoomId);
          }
          joinedRoomId = requestedRoomId;
          joinedUsername = requestedUsername;
          joinedSessionToken = typeof msg.sessionToken === "string" ? msg.sessionToken : null;
          if (!roomSockets.has(joinedRoomId)) roomSockets.set(joinedRoomId, new Set());
          roomSockets.get(joinedRoomId)!.add(ws);
          socketUsers.set(ws, requestedUsername);
          lastPushBySocket.delete(ws);
          // envia estado imediatamente ao entrar
          const idx = room.players.findIndex(p => p.username === joinedUsername);
          room.pings[idx] = Date.now();
          room.lastActivity = Date.now();
          broadcastRoomState(joinedRoomId, { full: true });
        } else if (msg.type === "ping" && joinedRoomId && joinedUsername) {
          if (!hasActiveAccountSession(joinedUsername, joinedSessionToken)) {
            ws.close(1008, "Account session revoked");
            return;
          }
          const room = activeRooms[joinedRoomId];
          if (room) {
            const idx = room.players.findIndex(p => p.username === joinedUsername);
            if (idx !== -1) { room.pings[idx] = Date.now(); room.lastActivity = Date.now(); }
          }
          try { ws.send(JSON.stringify({ type: 'pong' })); } catch {}
        } else if (msg.type === "activity" && joinedRoomId && joinedUsername) {
          const room = activeRooms[joinedRoomId];
          if (room) {
            const idx = slotOf(room, joinedUsername);
            const now = Date.now();
            if (forfeitIfInactive(room, now)) return;
            if ((idx === 0 || idx === 1) && !room.surrenderedBy && !room.winnerUsername &&
              now - room.activityAt[idx] >= 5000) {
              touchPlayerActivity(room, idx, now);
              markRoomsDirty();
            }
          }
        }
      } catch {}
    });
    ws.on("close", () => {
      if (joinedRoomId && roomSockets.has(joinedRoomId)) {
        roomSockets.get(joinedRoomId)!.delete(ws);
        if (roomSockets.get(joinedRoomId)!.size === 0) roomSockets.delete(joinedRoomId);
      }
      socketUsers.delete(ws);
      lastPushBySocket.delete(ws);
      joinedSessionToken = null;
    });
    ws.on("error", () => {
      if (joinedRoomId && roomSockets.has(joinedRoomId)) roomSockets.get(joinedRoomId)!.delete(ws);
      socketUsers.delete(ws);
      lastPushBySocket.delete(ws);
      joinedSessionToken = null;
    });
  });

  // Hook broadcast into existing HTTP mutacoes (submit, surrender, timeout) - monkey patch markRoomsDirty to also broadcast
  const _origMarkRoomsDirty = markRoomsDirty;
  // @ts-ignore
  (global as any).__broadcastRoomState = broadcastRoomState;

  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT} (HTTP+WebSocket /ws)`);
    const lanAddresses = [...new Set(Object.values(networkInterfaces())
      .flatMap(addresses => addresses || [])
      .filter(address =>
        address.family === "IPv4" &&
        !address.internal &&
        !address.address.startsWith("169.254."),
      )
      .map(address => address.address))];
    for (const address of lanAddresses) {
      console.log(`LAN access: http://${address}:${PORT}/`);
    }
  });
}

startServer();
 