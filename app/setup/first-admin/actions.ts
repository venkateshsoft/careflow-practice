"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { AdminBootstrapError, bootstrapFirstAdmin } from "@/lib/admin-bootstrap";

const passwordSchema = z.string().min(12).max(128).refine((value) => !/[\u0000-\u001f\u007f]/.test(value));

export async function setFirstAdminCredential(formData: FormData) {
  const secret = z.string().min(32).max(512).safeParse(formData.get("bootstrapSecret"));
  const password = passwordSchema.safeParse(formData.get("password"));
  const confirmation = z.string().safeParse(formData.get("confirmPassword"));
  if (!secret.success || !password.success || !confirmation.success || password.data !== confirmation.data) {
    redirect("/setup/first-admin?error=unavailable");
  }
  try {
    await bootstrapFirstAdmin(secret.data, password.data);
  } catch (error) {
    if (!(error instanceof AdminBootstrapError)) {
      // Avoid logging request data, hashes, secrets, or database details.
      console.error("First administrator bootstrap failed.");
    }
    redirect("/setup/first-admin?error=unavailable");
  }
  redirect("/login?bootstrap=complete");
}
