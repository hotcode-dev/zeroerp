import { newUuidV7, type Tier1Field, type UUIDv7, UuidSchema } from "@zeroerp/contracts";
import type { ModuleRecord, ModuleRouteContext } from "@zeroerp/contracts/server";
import {
  createModuleRouter,
  defineModule,
  defineTier1Screen,
  jsonResponse,
} from "@zeroerp/module-sdk";
import { z } from "zod";

export const EMPLOYEE_PROFILE_RECORD_TYPE = "employee_profile";

const emptyToUndefined = (val: unknown) =>
  typeof val === "string" && val.trim() === "" ? undefined : val;

const emptyToNull = (val: unknown) =>
  val === null || (typeof val === "string" && val.trim() === "") ? null : val;

export const EmployeeProfileSchema = z.object({
  userId: UuidSchema,
  employeeCode: z.string().trim().min(1).max(64),
  displayName: z.string().trim().min(1).max(160),
  email: z.preprocess(emptyToUndefined, z.string().trim().email().max(254).optional()),
  department: z.string().trim().max(120).default(""),
  jobTitle: z.string().trim().max(120).default(""),
  managerUserId: z.preprocess(emptyToNull, UuidSchema.nullable().default(null)),
  phone: z.string().trim().max(40).default(""),
  bankName: z.string().trim().max(120).default(""),
  bankAccountNo: z.string().trim().max(64).default(""),
  promptPayId: z.string().trim().max(64).default(""),
  contactId: z.preprocess(emptyToNull, UuidSchema.nullable().default(null)),
  status: z.enum(["active", "inactive"]).default("active"),
});

export type EmployeeProfileData = z.infer<typeof EmployeeProfileSchema>;

const CreateEmployeeProfileSchema = EmployeeProfileSchema.extend({
  userId: z.preprocess(emptyToUndefined, UuidSchema.optional()),
});

export interface EmployeeProfileRecord extends EmployeeProfileData {
  id: UUIDv7;
  createdAt: string;
  updatedAt: string;
}

export interface PeopleModuleService {
  getProfileByUserId(userId: UUIDv7): Promise<EmployeeProfileRecord | null>;
  listDirectReports(managerUserId: UUIDv7): Promise<EmployeeProfileRecord[]>;
}

const SelfEditProfileSchema = z.object({
  displayName: z.string().trim().min(1).max(160).optional(),
  phone: z.string().trim().max(40).optional(),
  bankName: z.string().trim().max(120).optional(),
  bankAccountNo: z.string().trim().max(64).optional(),
  promptPayId: z.string().trim().max(64).optional(),
});

const PatchProfileSchema = z.object({
  employeeCode: z.string().trim().min(1).max(64).optional(),
  displayName: z.string().trim().min(1).max(160).optional(),
  email: z.preprocess(emptyToUndefined, z.string().trim().email().max(254).optional()),
  department: z.string().trim().max(120).optional(),
  jobTitle: z.string().trim().max(120).optional(),
  managerUserId: z.preprocess(emptyToNull, UuidSchema.nullable()).optional(),
  phone: z.string().trim().max(40).optional(),
  bankName: z.string().trim().max(120).optional(),
  bankAccountNo: z.string().trim().max(64).optional(),
  promptPayId: z.string().trim().max(64).optional(),
  contactId: z.preprocess(emptyToNull, UuidSchema.nullable()).optional(),
  status: z.enum(["active", "inactive"]).optional(),
});

function toProfileRecord(row: {
  id: UUIDv7;
  data: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}): EmployeeProfileRecord {
  const parsed = EmployeeProfileSchema.parse(row.data);
  return {
    id: row.id,
    ...parsed,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

// GET/PUT /me both delegate here so the list+find+404 preamble — and the
// PROFILE_NOT_FOUND response shape — stay single-sourced (Ponytail Rung 2).
async function ownProfileRowOr404(ctx: ModuleRouteContext): Promise<ModuleRecord | Response> {
  const rows = await ctx.storage.list({
    recordType: EMPLOYEE_PROFILE_RECORD_TYPE,
    limit: 500,
  });
  const match = rows.find((r) => r.data.userId === ctx.principal.userId);
  if (!match) {
    return jsonResponse(
      {
        code: "PROFILE_NOT_FOUND",
        message: "No employee profile found for the current user.",
      },
      404,
    );
  }
  return match;
}

// The displayName form field shared by the my-profile self-service form and
// the directory create-form (Ponytail Rung 2: single source) — one required
// text input rendered identically in both.
const displayNameField: Tier1Field = {
  name: "displayName",
  labelEn: "Display Name",
  labelLocal: "ชื่อที่แสดง",
  type: "text",
  required: true,
};

const myProfileScreen = defineTier1Screen({
  schemaVersion: 1,
  id: "my-profile",
  titleEn: "My Profile",
  titleLocal: "โปรไฟล์ของฉัน",
  descriptionEn: "View your employment details and update your contact and payout information.",
  descriptionLocal: "ตรวจสอบข้อมูลพนักงานและอัปเดตข้อมูลติดต่อและบัญชีรับเงินคืน",
  permission: "ext.people:read:own",
  blocks: [
    {
      type: "form",
      id: "my-profile-form",
      titleEn: "Personal & Payout Details",
      titleLocal: "ข้อมูลส่วนตัวและบัญชีรับเงิน",
      descriptionEn:
        "Employment code, department, and job title are managed by your administrator.",
      descriptionLocal: "รหัสพนักงาน แผนก และตำแหน่งงานจัดการโดยผู้ดูแลระบบ",
      sourcePath: "/me",
      submitPath: "/me",
      method: "PUT",
      submitLabelEn: "Save Profile",
      submitLabelLocal: "บันทึกโปรไฟล์",
      permission: "ext.people:write:own",
      fields: [
        {
          name: "employeeCode",
          labelEn: "Employee Code",
          labelLocal: "รหัสพนักงาน",
          type: "text",
          readOnly: true,
        },
        {
          name: "department",
          labelEn: "Department",
          labelLocal: "แผนก",
          type: "text",
          readOnly: true,
        },
        {
          name: "jobTitle",
          labelEn: "Job Title",
          labelLocal: "ตำแหน่งงาน",
          type: "text",
          readOnly: true,
        },
        displayNameField,
        {
          name: "phone",
          labelEn: "Phone",
          labelLocal: "เบอร์โทรศัพท์",
          type: "text",
          placeholder: "+66 81 234 5678",
        },
        {
          name: "bankName",
          labelEn: "Bank Name",
          labelLocal: "ธนาคาร",
          type: "text",
          placeholder: "Kasikornbank (KBANK)",
        },
        {
          name: "bankAccountNo",
          labelEn: "Bank Account Number",
          labelLocal: "เลขที่บัญชีธนาคาร",
          type: "text",
          placeholder: "012-3-45678-9",
        },
        {
          name: "promptPayId",
          labelEn: "PromptPay ID",
          labelLocal: "พร้อมเพย์",
          type: "text",
          placeholder: "0812345678",
        },
      ],
    },
  ],
});

const peopleDirectoryScreen = defineTier1Screen({
  schemaVersion: 1,
  id: "directory",
  titleEn: "People Directory",
  titleLocal: "ทำเนียบบุคลากร",
  descriptionEn: "Manage employee profiles, departments, managers, and payout details.",
  descriptionLocal: "จัดการข้อมูลพนักงาน แผนก หัวหน้างาน และบัญชีรับเงินคืน",
  permission: "ext.people:read:all",
  blocks: [
    {
      type: "summary_cards",
      id: "people-summary",
      sourcePath: "/summary",
      cards: [
        {
          key: "totalEmployees",
          labelEn: "Total Profiles",
          labelLocal: "พนักงานทั้งหมด",
          format: "integer",
        },
        {
          key: "activeEmployees",
          labelEn: "Active Employees",
          labelLocal: "พนักงานที่ปฏิบัติงานอยู่",
          format: "integer",
        },
        {
          key: "departmentsCount",
          labelEn: "Departments",
          labelLocal: "จำนวนแผนก",
          format: "integer",
        },
      ],
    },
    {
      type: "table",
      id: "people-table",
      titleEn: "Employees",
      titleLocal: "รายชื่อพนักงาน",
      sourcePath: "/profiles",
      idKey: "id",
      emptyMessageEn: "No employee profiles yet. Add your first employee profile.",
      emptyMessageLocal: "ยังไม่มีข้อมูลพนักงาน เริ่มเพิ่มข้อมูลพนักงานคนแรก",
      columns: [
        { key: "employeeCode", labelEn: "Code", labelLocal: "รหัส", format: "badge" },
        { key: "displayName", labelEn: "Name", labelLocal: "ชื่อ", format: "text" },
        { key: "department", labelEn: "Department", labelLocal: "แผนก", format: "text" },
        { key: "jobTitle", labelEn: "Title", labelLocal: "ตำแหน่ง", format: "text" },
        { key: "status", labelEn: "Status", labelLocal: "สถานะ", format: "badge" },
      ],
      createForm: {
        buttonLabelEn: "Add Employee",
        buttonLabelLocal: "เพิ่มพนักงาน",
        titleEn: "Create Employee Profile",
        titleLocal: "สร้างโปรไฟล์พนักงาน",
        submitPath: "/profiles",
        permission: "ext.people:manage:all",
        fields: [
          {
            name: "userId",
            labelEn: "Linked User Account",
            labelLocal: "บัญชีผู้ใช้ที่เชื่อมต่อ",
            type: "select",
            required: false,
            defaultValue: "",
            options: [
              {
                value: "",
                labelEn: "No linked account (auto-generate ID)",
                labelLocal: "ไม่เชื่อมต่อบัญชีผู้ใช้ (สร้างรหัสอัตโนมัติ)",
              },
            ],
            optionsSourcePath: "/users",
          },
          {
            name: "employeeCode",
            labelEn: "Employee Code",
            labelLocal: "รหัสพนักงาน",
            type: "text",
            required: true,
            placeholder: "EMP-001",
          },
          displayNameField,
          {
            name: "email",
            labelEn: "Work Email",
            labelLocal: "อีเมลทำงาน",
            type: "text",
          },
          {
            name: "department",
            labelEn: "Department",
            labelLocal: "แผนก",
            type: "text",
            placeholder: "Operations",
          },
          {
            name: "jobTitle",
            labelEn: "Job Title",
            labelLocal: "ตำแหน่งงาน",
            type: "text",
            placeholder: "Account Executive",
          },
          {
            name: "status",
            labelEn: "Status",
            labelLocal: "สถานะ",
            type: "select",
            defaultValue: "active",
            options: [
              { value: "active", labelEn: "Active", labelLocal: "ปฏิบัติงานอยู่" },
              { value: "inactive", labelEn: "Inactive", labelLocal: "ไม่ใช้งาน" },
            ],
          },
        ],
      },
    },
  ],
});

export const peopleModule = defineModule({
  moduleApiVersion: 1,
  id: "ext.people",
  description:
    "Employee directory, manager hierarchy, AP payout links, and self-service Employee Portal.",
  translations: {
    th: {
      "module.description": "ทำเนียบพนักงาน โครงสร้างหัวหน้างาน การผูกบัญชีจ่ายเงิน และพอร์ทัลพนักงาน",
    },
  },
  packageName: "@zeroerp/core",
  version: "0.1.0",
  kind: "feature",
  builtin: false,
  permissions: [
    {
      key: "ext.people:read:own",
      labelEn: "Read Own Profile",
      labelLocal: "ดูโปรไฟล์ของตนเอง",
      descriptionEn: "View your own employee profile in the Employee Portal.",
      scope: "own",
    },
    {
      key: "ext.people:write:own",
      labelEn: "Edit Own Profile",
      labelLocal: "แก้ไขโปรไฟล์ของตนเอง",
      descriptionEn: "Update your own contact and payout details.",
      scope: "own",
    },
    {
      key: "ext.people:read:all",
      labelEn: "Read People Directory",
      labelLocal: "ดูทำเนียบบุคลากร",
      descriptionEn: "View all employee profiles in the organization.",
      scope: "entity",
    },
    {
      key: "ext.people:manage:all",
      labelEn: "Manage People Directory",
      labelLocal: "จัดการทำเนียบบุคลากร",
      descriptionEn: "Create and update employee profiles, managers, and linked AP contacts.",
      scope: "entity",
    },
  ],
  contributedRoles: [
    {
      slug: "employee",
      name: "Employee",
      description: "Self-service employee portal access.",
      permissions: ["ext.people:read:own", "ext.people:write:own"],
    },
  ],
  defaultRoleGrants: {
    admin: ["ext.people:read:all", "ext.people:manage:all"],
    accountant: ["ext.people:read:all"],
  },
  recordSchemas: {
    [EMPLOYEE_PROFILE_RECORD_TYPE]: {
      currentVersion: 1,
      schema: EmployeeProfileSchema,
    },
  },
  ui: {
    navItems: [
      {
        id: "my-profile",
        labelEn: "My Profile",
        labelLocal: "โปรไฟล์ของฉัน",
        href: "/modules/ext.people/my-profile",
        permission: "ext.people:read:own",
        surface: "employee",
      },
      {
        id: "directory",
        labelEn: "People",
        labelLocal: "บุคลากร",
        href: "/modules/ext.people/directory",
        permission: "ext.people:read:all",
        surface: "erp",
      },
    ],
    tier1Schemas: [myProfileScreen, peopleDirectoryScreen],
  },
  skills: [
    {
      id: "people-directory",
      name: "People Directory",
      description: "Query employee profiles, departments, and reporting lines in ZeroERP.",
      instructionsMarkdown:
        "Use `list_employees` (optional `department` or `status`) or `get_employee_profile` (`userId` or `employeeCode`) to inspect employee directory metadata.",
    },
  ],
  provideServices(ctx): Record<string, unknown> {
    const service: PeopleModuleService = {
      async getProfileByUserId(userId: UUIDv7): Promise<EmployeeProfileRecord | null> {
        const rows = await ctx.storage.list({
          recordType: EMPLOYEE_PROFILE_RECORD_TYPE,
          limit: 500,
        });
        const match = rows.find((r) => r.data.userId === userId);
        return match ? toProfileRecord(match) : null;
      },
      async listDirectReports(managerUserId: UUIDv7): Promise<EmployeeProfileRecord[]> {
        const rows = await ctx.storage.list({
          recordType: EMPLOYEE_PROFILE_RECORD_TYPE,
          limit: 500,
        });
        return rows
          .filter((r) => r.data.managerUserId === managerUserId && r.data.status === "active")
          .map((r) => toProfileRecord(r));
      },
    };
    return service as unknown as Record<string, unknown>;
  },
  registerRoutes(ctx) {
    return createModuleRouter(ctx, [
      {
        method: "GET",
        path: "/me",
        permission: "ext.people:read:own",
        async handler() {
          const match = await ownProfileRowOr404(ctx);
          if (match instanceof Response) return match;
          return jsonResponse(toProfileRecord(match));
        },
      },
      {
        method: "PUT",
        path: "/me",
        permission: "ext.people:write:own",
        async handler({ request }) {
          const match = await ownProfileRowOr404(ctx);
          if (match instanceof Response) return match;
          const existing = EmployeeProfileSchema.parse(match.data);
          // Self-service edit strictly restricts updates to self-editable fields.
          const patch = SelfEditProfileSchema.parse(await request.json());
          const nextData: EmployeeProfileData = {
            ...existing,
            ...(patch.displayName !== undefined ? { displayName: patch.displayName } : {}),
            ...(patch.phone !== undefined ? { phone: patch.phone } : {}),
            ...(patch.bankName !== undefined ? { bankName: patch.bankName } : {}),
            ...(patch.bankAccountNo !== undefined ? { bankAccountNo: patch.bankAccountNo } : {}),
            ...(patch.promptPayId !== undefined ? { promptPayId: patch.promptPayId } : {}),
          };
          const updated = await ctx.storage.put({
            recordType: EMPLOYEE_PROFILE_RECORD_TYPE,
            recordId: match.id,
            schemaVersion: 1,
            uniqueKey: existing.userId,
            sortKey: existing.employeeCode.toLowerCase(),
            data: nextData,
          });
          return jsonResponse(toProfileRecord(updated));
        },
      },
      {
        method: "GET",
        path: "/summary",
        permission: "ext.people:read:all",
        async handler() {
          const rows = await ctx.storage.list({
            recordType: EMPLOYEE_PROFILE_RECORD_TYPE,
            limit: 500,
          });
          let activeEmployees = 0;
          const departments = new Set<string>();
          for (const row of rows) {
            if (row.data.status === "active") activeEmployees += 1;
            const dept = typeof row.data.department === "string" ? row.data.department.trim() : "";
            if (dept) departments.add(dept.toLowerCase());
          }
          return jsonResponse({
            totalEmployees: rows.length,
            activeEmployees,
            departmentsCount: departments.size,
          });
        },
      },
      {
        method: "GET",
        path: "/users",
        permission: "ext.people:manage:all",
        async handler() {
          const [orgUsers, existingProfiles] = await Promise.all([
            ctx.users ? ctx.users.listOrgUsers() : Promise.resolve([]),
            ctx.storage.list({
              recordType: EMPLOYEE_PROFILE_RECORD_TYPE,
              limit: 500,
            }),
          ]);
          const linkedUserIds = new Set(
            existingProfiles
              .map((r) => (typeof r.data.userId === "string" ? r.data.userId : null))
              .filter((id): id is string => id !== null),
          );
          const items = orgUsers
            .filter((u) => u.isActive && !linkedUserIds.has(u.id))
            .map((u) => ({
              value: u.id,
              labelEn: u.displayName ? `${u.displayName} (${u.email})` : u.email,
            }));
          return jsonResponse({ items });
        },
      },
      {
        method: "GET",
        path: "/profiles",
        permission: "ext.people:read:all",
        async handler({ query }) {
          const limit = Math.min(500, Math.max(1, Number(query.get("limit") ?? "200") || 200));
          const rows = await ctx.storage.list({
            recordType: EMPLOYEE_PROFILE_RECORD_TYPE,
            limit,
          });
          return jsonResponse({
            items: rows.map((r) => toProfileRecord(r)),
          });
        },
      },
      {
        method: "POST",
        path: "/profiles",
        permission: "ext.people:manage:all",
        async handler({ request }) {
          const input = CreateEmployeeProfileSchema.parse(await request.json());
          const parsed: EmployeeProfileData = {
            ...input,
            userId: input.userId ?? newUuidV7(),
          };
          const rec = await ctx.storage.put({
            recordType: EMPLOYEE_PROFILE_RECORD_TYPE,
            schemaVersion: 1,
            uniqueKey: parsed.userId,
            sortKey: parsed.employeeCode.toLowerCase(),
            data: parsed,
          });
          return jsonResponse(toProfileRecord(rec), 201);
        },
      },
      {
        method: "PATCH",
        path: "/profiles/:id",
        permission: "ext.people:manage:all",
        async handler({ params, request }) {
          const existingRow = await ctx.storage.get(EMPLOYEE_PROFILE_RECORD_TYPE, params.id ?? "");
          if (!existingRow) {
            return jsonResponse(
              { code: "PROFILE_NOT_FOUND", message: "Employee profile not found." },
              404,
            );
          }
          const existing = EmployeeProfileSchema.parse(existingRow.data);
          const patch = PatchProfileSchema.parse(await request.json());
          const nextData = EmployeeProfileSchema.parse({
            ...existing,
            ...patch,
          });
          const updated = await ctx.storage.put({
            recordType: EMPLOYEE_PROFILE_RECORD_TYPE,
            recordId: existingRow.id,
            schemaVersion: 1,
            uniqueKey: nextData.userId,
            sortKey: nextData.employeeCode.toLowerCase(),
            data: nextData,
          });
          return jsonResponse(toProfileRecord(updated));
        },
      },
    ]);
  },
  registerMcpTools() {
    return [
      {
        name: "list_employees",
        description: "List employee directory profiles configured for the current legal entity.",
        inputSchema: z.object({
          department: z.string().optional().describe("Optional department filter"),
          status: z.enum(["active", "inactive"]).optional().describe("Optional status filter"),
        }),
        readOnly: true,
        async execute(rawArgs, ctx) {
          const args = z
            .object({
              department: z.string().optional(),
              status: z.enum(["active", "inactive"]).optional(),
            })
            .parse(rawArgs ?? {});
          const rows =
            (await ctx.storage?.list({ recordType: EMPLOYEE_PROFILE_RECORD_TYPE, limit: 200 })) ??
            [];
          const filtered = rows.filter((r) => {
            if (args.status && r.data.status !== args.status) return false;
            if (
              args.department &&
              String(r.data.department ?? "").toLowerCase() !== args.department.toLowerCase()
            ) {
              return false;
            }
            return true;
          });
          if (filtered.length === 0) {
            return { markdown: "No employee profiles found." };
          }
          const lines = filtered.map(
            (r) =>
              `- **${String(r.data.employeeCode)}** | ${String(r.data.displayName)} — ${String(r.data.jobTitle || "—")} (${String(r.data.department || "—")}) [${String(r.data.status)}]`,
          );
          return { markdown: `### Employees (${filtered.length})\n${lines.join("\n")}` };
        },
      },
      {
        name: "get_employee_profile",
        description: "Look up an employee profile by userId or employeeCode.",
        inputSchema: z.object({
          userId: UuidSchema.optional(),
          employeeCode: z.string().min(1).optional(),
        }),
        readOnly: true,
        async execute(rawArgs, ctx) {
          const args = z
            .object({
              userId: UuidSchema.optional(),
              employeeCode: z.string().min(1).optional(),
            })
            .parse(rawArgs ?? {});
          const rows =
            (await ctx.storage?.list({ recordType: EMPLOYEE_PROFILE_RECORD_TYPE, limit: 500 })) ??
            [];
          const match = rows.find(
            (r) =>
              (args.userId && r.data.userId === args.userId) ||
              (args.employeeCode &&
                String(r.data.employeeCode ?? "").toLowerCase() ===
                  args.employeeCode.toLowerCase()),
          );
          if (!match) {
            return { markdown: "Employee profile not found." };
          }
          const p = toProfileRecord(match);
          return {
            markdown: [
              `### ${p.displayName} (\`${p.employeeCode}\`)`,
              `- **Department:** ${p.department || "—"}`,
              `- **Job Title:** ${p.jobTitle || "—"}`,
              `- **Status:** ${p.status}`,
              `- **Linked AP Contact:** ${p.contactId ?? "Not linked"}`,
            ].join("\n"),
          };
        },
      },
    ];
  },
});
