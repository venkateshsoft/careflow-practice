"use server";

import { Role } from "@prisma/client";
import { redirect } from "next/navigation";
import { z } from "zod";
import { currentUser } from "@/lib/auth";
import { canManageUsers, changeOwnPassword, createStaffAccount, setTemporaryPassword, updateStaffAccount, UserManagementError } from "@/lib/user-management";

const roleValues = [Role.ADMIN, Role.PROVIDER, Role.CLINICAL_STAFF, Role.RECEPTIONIST, Role.BILLING] as const;
const identitySchema = z.object({
  displayName: z.string().trim().min(1).max(100),
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  role: z.enum(roleValues),
  providerId: z.string().trim().max(100).transform((value) => value || null),
});
const passwordSchema = z.string().min(12).max(128).refine((value) => !/[\u0000-\u001f\u007f]/.test(value));

function errorCode(error: unknown): string {
  if (error instanceof UserManagementError) return error.code.toLowerCase().replaceAll("_", "-");
  if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") return "email-in-use";
  return "operation-failed";
}

async function requireAdmin() {
  const actor = await currentUser();
  if (!actor || !canManageUsers(actor)) redirect("/?error=unauthorized");
  return actor;
}

export async function createStaff(formData: FormData) {
  const actor = await requireAdmin();
  const parsed = identitySchema.extend({ password: passwordSchema }).safeParse({
    displayName: formData.get("displayName"), email: formData.get("email"), role: formData.get("role"),
    providerId: formData.get("providerId"), password: formData.get("password"),
  });
  if (!parsed.success) redirect("/admin/users?error=invalid-input");
  try { await createStaffAccount(actor, parsed.data); }
  catch (error) { redirect(`/admin/users?error=${errorCode(error)}`); }
  redirect("/admin/users?created=1");
}

export async function updateStaff(formData: FormData) {
  const actor = await requireAdmin();
  const userId = z.string().min(1).max(100).safeParse(formData.get("userId"));
  const active = z.enum(["true", "false"]).safeParse(formData.get("active"));
  const parsed = identitySchema.safeParse({
    displayName: formData.get("displayName"), email: formData.get("email"), role: formData.get("role"), providerId: formData.get("providerId"),
  });
  if (!userId.success || !active.success || !parsed.success) redirect("/admin/users?error=invalid-input");
  try { await updateStaffAccount(actor, userId.data, { ...parsed.data, active: active.data === "true" }); }
  catch (error) { redirect(`/admin/users?error=${errorCode(error)}`); }
  redirect("/admin/users?updated=1");
}

export async function resetStaffPassword(formData: FormData) {
  const actor = await requireAdmin();
  const userId = z.string().min(1).max(100).safeParse(formData.get("userId"));
  const password = passwordSchema.safeParse(formData.get("temporaryPassword"));
  if (!userId.success || !password.success) redirect("/admin/users?error=invalid-input");
  try { await setTemporaryPassword(actor, userId.data, password.data); }
  catch (error) { redirect(`/admin/users?error=${errorCode(error)}`); }
  redirect("/admin/users?password-reset=1");
}

export async function changePassword(formData: FormData) {
  const actor = await currentUser({ allowPasswordChange: true });
  if (!actor) redirect("/login?error=signin");
  const currentPassword = z.string().min(1).max(128).safeParse(formData.get("currentPassword"));
  const newPassword = passwordSchema.safeParse(formData.get("newPassword"));
  const confirmation = z.string().safeParse(formData.get("confirmPassword"));
  if (!currentPassword.success || !newPassword.success || !confirmation.success || newPassword.data !== confirmation.data) redirect("/account/password?error=invalid-input");
  try { await changeOwnPassword(actor, currentPassword.data, newPassword.data); }
  catch (error) { redirect(`/account/password?error=${errorCode(error)}`); }
  redirect("/login?password-changed=1");
}
