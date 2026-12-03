import {
  pgTable,
  uuid,
  text,
  bigint,
  date,
  jsonb,
  timestamp,
  primaryKey,
  index,
} from "drizzle-orm/pg-core";

export type Split = { user_id: string; amount_paisa: number };

export const groups = pgTable("groups", {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  description: text().notNull().default(""),
  inviteCode: text("invite_code").notNull().unique(),
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const groupMembers = pgTable(
  "group_members",
  {
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    email: text().notNull().default(""),
    displayName: text("display_name").notNull().default(""),
    joinedAt: timestamp("joined_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.userId] }), index("group_members_user_idx").on(t.userId)],
);

export const expenses = pgTable(
  "expenses",
  {
    id: uuid().primaryKey().defaultRandom(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    description: text().notNull(),
    amountPaisa: bigint("amount_paisa", { mode: "number" }).notNull(),
    expenseDate: date("expense_date", { mode: "string" }).notNull(),
    category: text().notNull().default("Other"),
    paidBy: text("paid_by").notNull(),
    splitType: text("split_type").notNull().default("equal"),
    splits: jsonb().$type<Split[]>().notNull().default([]),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("expenses_group_idx").on(t.groupId)],
);

export const settlements = pgTable(
  "settlements",
  {
    id: uuid().primaryKey().defaultRandom(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    paidBy: text("paid_by").notNull(),
    paidTo: text("paid_to").notNull(),
    amountPaisa: bigint("amount_paisa", { mode: "number" }).notNull(),
    settlementDate: date("settlement_date", { mode: "string" }).notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("settlements_group_idx").on(t.groupId)],
);
