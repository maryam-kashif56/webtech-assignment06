import type { Config, Context } from "@netlify/server";
import { and, desc, eq, inArray } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { db } from "../../db/index.js";
import { expenses, groupMembers, groups, settlements, type Split } from "../../db/schema.js";

export const config: Config = { path: "/api/*" };

const CATEGORIES = ["Food", "Rent", "Transport", "Utilities", "Shopping", "Entertainment", "Other"];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type AuthUser = { id: string; email: string; name: string };

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

// ---------- Auth (Netlify Identity) ----------

// Short-lived per-instance cache so every API call doesn't round-trip to Identity.
const tokenCache = new Map<string, { user: AuthUser; expires: number }>();

function readToken(req: Request): string | null {
  const header = req.headers.get("authorization");
  if (header?.startsWith("Bearer ")) return header.slice(7).trim() || null;
  const cookie = req.headers.get("cookie") || "";
  const match = cookie.match(/(?:^|;\s*)nf_jwt=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

async function requireUser(req: Request): Promise<AuthUser> {
  const token = readToken(req);
  if (!token) throw new HttpError(401, "Please log in to continue.");

  const cached = tokenCache.get(token);
  if (cached && cached.expires > Date.now()) return cached.user;

  const identityUrl = new URL("/.netlify/identity/user", req.url);
  const res = await fetch(identityUrl, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) throw new HttpError(401, "Your session has expired. Please log in again.");

  const data = (await res.json()) as {
    id: string;
    email: string;
    user_metadata?: { full_name?: string; display_name?: string };
  };
  const user: AuthUser = {
    id: data.id,
    email: data.email,
    name: data.user_metadata?.display_name || data.user_metadata?.full_name || data.email.split("@")[0],
  };

  if (tokenCache.size > 1000) tokenCache.clear();
  tokenCache.set(token, { user, expires: Date.now() + 60_000 });
  return user;
}

// ---------- Helpers ----------

const json = (data: unknown, status = 200) => Response.json(data, { status });

async function body(req: Request): Promise<Record<string, any>> {
  try {
    const data = await req.json();
    return data && typeof data === "object" ? data : {};
  } catch {
    throw new HttpError(400, "Invalid request body.");
  }
}

const str = (value: unknown, max: number) => String(value ?? "").trim().slice(0, max);

function paisa(value: unknown): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) throw new HttpError(400, "Enter a valid amount.");
  return n;
}

function validDate(value: unknown): string {
  const s = String(value ?? "");
  if (!DATE_RE.test(s) || Number.isNaN(Date.parse(s))) throw new HttpError(400, "Enter a valid date.");
  return s;
}

const newInviteCode = () => randomBytes(9).toString("base64url");

async function requireMembership(groupId: string, userId: string) {
  if (!UUID_RE.test(groupId)) throw new HttpError(404, "Group not found.");
  const rows = await db
    .select({ groupId: groupMembers.groupId })
    .from(groupMembers)
    .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId)))
    .limit(1);
  if (!rows.length) throw new HttpError(404, "Group not found.");
}

async function memberIds(groupId: string): Promise<Set<string>> {
  const rows = await db.select({ userId: groupMembers.userId }).from(groupMembers).where(eq(groupMembers.groupId, groupId));
  return new Set(rows.map((r) => r.userId));
}

async function parseExpense(input: Record<string, any>, groupId: string) {
  const description = str(input.description, 100);
  if (!description) throw new HttpError(400, "Add a description.");

  const total = paisa(input.amount_paisa);
  const expenseDate = validDate(input.expense_date);
  const category = CATEGORIES.includes(input.category) ? input.category : "Other";
  const splitType = input.split_type === "custom" ? "custom" : "equal";

  const members = await memberIds(groupId);
  const paidBy = String(input.paid_by ?? "");
  if (!members.has(paidBy)) throw new HttpError(400, "The payer must be a group member.");

  const rawSplits: unknown[] = Array.isArray(input.splits) ? input.splits : [];
  const seen = new Set<string>();
  const splits: Split[] = rawSplits.map((s: any) => {
    const userId = String(s?.user_id ?? "");
    const amount = Number(s?.amount_paisa);
    if (!members.has(userId) || seen.has(userId)) throw new HttpError(400, "Splits must be between group members.");
    if (!Number.isSafeInteger(amount) || amount < 0) throw new HttpError(400, "Split amounts must be valid.");
    seen.add(userId);
    return { user_id: userId, amount_paisa: amount };
  });

  if (!splits.length) throw new HttpError(400, "Select at least one member to split with.");
  if (splits.reduce((sum, s) => sum + s.amount_paisa, 0) !== total) {
    throw new HttpError(400, "Split amounts must add up exactly to the total.");
  }

  return { description, amountPaisa: total, expenseDate, category, paidBy, splitType, splits };
}

// ---------- Serializers (snake_case for the browser) ----------

const groupOut = (g: typeof groups.$inferSelect) => ({
  id: g.id,
  name: g.name,
  description: g.description,
  invite_code: g.inviteCode,
});

const memberOut = (m: typeof groupMembers.$inferSelect) => ({
  user_id: m.userId,
  email: m.email,
  display_name: m.displayName,
});

const expenseOut = (e: typeof expenses.$inferSelect) => ({
  id: e.id,
  group_id: e.groupId,
  description: e.description,
  amount_paisa: e.amountPaisa,
  expense_date: e.expenseDate,
  category: e.category,
  paid_by: e.paidBy,
  split_type: e.splitType,
  splits: e.splits,
});

const settlementOut = (s: typeof settlements.$inferSelect) => ({
  id: s.id,
  group_id: s.groupId,
  paid_by: s.paidBy,
  paid_to: s.paidTo,
  amount_paisa: s.amountPaisa,
  settlement_date: s.settlementDate,
});

// ---------- Routes ----------

async function route(req: Request): Promise<Response> {
  const { pathname } = new URL(req.url);
  const parts = pathname.replace(/^\/api\/?/, "").split("/").filter(Boolean);
  const method = req.method;

  // Writes are authenticated by cookie, so reject cross-site requests.
  if (method !== "GET" && method !== "HEAD") {
    const origin = req.headers.get("origin");
    if (origin) {
      let originHost = "";
      try {
        originHost = new URL(origin).host;
      } catch {}
      const allowed = [new URL(req.url).host, req.headers.get("x-forwarded-host"), req.headers.get("host")];
      if (!allowed.includes(originHost)) throw new HttpError(403, "Forbidden.");
    }
  }

  const user = await requireUser(req);

  // GET /api/groups — groups the user belongs to
  if (parts[0] === "groups" && parts.length === 1 && method === "GET") {
    const memberships = await db
      .select({ groupId: groupMembers.groupId })
      .from(groupMembers)
      .where(eq(groupMembers.userId, user.id));
    if (!memberships.length) return json([]);
    const rows = await db
      .select()
      .from(groups)
      .where(inArray(groups.id, memberships.map((m) => m.groupId)))
      .orderBy(desc(groups.createdAt));
    return json(rows.map(groupOut));
  }

  // POST /api/groups — create a group and join it
  if (parts[0] === "groups" && parts.length === 1 && method === "POST") {
    const input = await body(req);
    const name = str(input.name, 60);
    if (!name) throw new HttpError(400, "Group name is required.");
    const [group] = await db
      .insert(groups)
      .values({ name, description: str(input.description, 120), inviteCode: newInviteCode(), createdBy: user.id })
      .returning();
    await db.insert(groupMembers).values({ groupId: group.id, userId: user.id, email: user.email, displayName: user.name });
    return json(groupOut(group), 201);
  }

  // GET /api/groups/:id — full group detail
  if (parts[0] === "groups" && parts.length === 2 && method === "GET") {
    const groupId = parts[1];
    await requireMembership(groupId, user.id);
    const [[group], m, e, s] = await Promise.all([
      db.select().from(groups).where(eq(groups.id, groupId)).limit(1),
      db.select().from(groupMembers).where(eq(groupMembers.groupId, groupId)).orderBy(groupMembers.joinedAt),
      db
        .select()
        .from(expenses)
        .where(eq(expenses.groupId, groupId))
        .orderBy(desc(expenses.expenseDate), desc(expenses.createdAt)),
      db
        .select()
        .from(settlements)
        .where(eq(settlements.groupId, groupId))
        .orderBy(desc(settlements.settlementDate), desc(settlements.createdAt)),
    ]);
    if (!group) throw new HttpError(404, "Group not found.");
    return json({
      group: groupOut(group),
      members: m.map(memberOut),
      expenses: e.map(expenseOut),
      settlements: s.map(settlementOut),
    });
  }

  // POST /api/groups/:id/expenses
  if (parts[0] === "groups" && parts[2] === "expenses" && parts.length === 3 && method === "POST") {
    const groupId = parts[1];
    await requireMembership(groupId, user.id);
    const values = await parseExpense(await body(req), groupId);
    const [row] = await db
      .insert(expenses)
      .values({ ...values, groupId, createdBy: user.id })
      .returning();
    return json(expenseOut(row), 201);
  }

  // POST /api/groups/:id/settlements
  if (parts[0] === "groups" && parts[2] === "settlements" && parts.length === 3 && method === "POST") {
    const groupId = parts[1];
    await requireMembership(groupId, user.id);
    const input = await body(req);
    const members = await memberIds(groupId);
    const paidBy = String(input.paid_by ?? "");
    const paidTo = String(input.paid_to ?? "");
    if (!members.has(paidBy) || !members.has(paidTo) || paidBy === paidTo) {
      throw new HttpError(400, "Choose two different members and enter a valid amount.");
    }
    const [row] = await db
      .insert(settlements)
      .values({
        groupId,
        paidBy,
        paidTo,
        amountPaisa: paisa(input.amount_paisa),
        settlementDate: validDate(input.settlement_date),
        createdBy: user.id,
      })
      .returning();
    return json(settlementOut(row), 201);
  }

  // PUT / DELETE /api/expenses/:id
  if (parts[0] === "expenses" && parts.length === 2 && (method === "PUT" || method === "DELETE")) {
    const id = parts[1];
    if (!UUID_RE.test(id)) throw new HttpError(404, "Expense not found.");
    const [existing] = await db.select().from(expenses).where(eq(expenses.id, id)).limit(1);
    if (!existing) throw new HttpError(404, "Expense not found.");
    await requireMembership(existing.groupId, user.id);

    if (method === "DELETE") {
      await db.delete(expenses).where(eq(expenses.id, id));
      return json({ ok: true });
    }

    const values = await parseExpense(await body(req), existing.groupId);
    const [row] = await db.update(expenses).set(values).where(eq(expenses.id, id)).returning();
    return json(expenseOut(row));
  }

  // POST /api/join — join a group with its invite code
  if (parts[0] === "join" && parts.length === 1 && method === "POST") {
    const code = str((await body(req)).code, 64);
    const [group] = code ? await db.select().from(groups).where(eq(groups.inviteCode, code)).limit(1) : [];
    if (!group) throw new HttpError(404, "This invite link is invalid.");
    await db
      .insert(groupMembers)
      .values({ groupId: group.id, userId: user.id, email: user.email, displayName: user.name })
      .onConflictDoNothing();
    return json(groupOut(group));
  }

  throw new HttpError(404, "Not found.");
}

export default async (req: Request, _context: Context) => {
  try {
    return await route(req);
  } catch (error) {
    if (error instanceof HttpError) return json({ error: error.message }, error.status);
    console.error(error);
    return json({ error: "Something went wrong. Please try again." }, 500);
  }
};
