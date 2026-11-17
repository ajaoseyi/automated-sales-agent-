"use server";
import { redirect } from "next/navigation";
import { z } from "zod";
import { createBusiness } from "@sa/db";
import { getDb } from "@/lib/db";
import { requireUser } from "@/lib/session";

const Input = z.object({ name: z.string().trim().min(2).max(120), category: z.string().trim().max(80).optional() });

export async function createBusinessAction(formData: FormData) {
  const user = await requireUser();
  const input = Input.parse({ name: formData.get("name"), category: formData.get("category") || undefined });
  const id = await createBusiness(getDb(), user.id, input);
  redirect(`/b/${id}/onboarding/basics`);
}
