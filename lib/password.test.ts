import { describe, expect, it } from "vitest";
import { hashPassword, isValidPassword, verifyPassword } from "./password";

describe("password credential handling", () => {
  it("requires a strong bounded password and stores a derived hash only", async () => {
    expect(isValidPassword("short")).toBe(false);
    expect(isValidPassword("this is a long demo password")).toBe(true);
    const password = "Synthetic-Only-Password-123";
    const encoded = await hashPassword(password);
    expect(encoded).toMatch(/^scrypt\$16384\$8\$1\$/);
    expect(encoded).not.toContain(password);
    await expect(verifyPassword(password, encoded)).resolves.toBe(true);
    await expect(verifyPassword("incorrect password", encoded)).resolves.toBe(false);
    await expect(verifyPassword(password, null)).resolves.toBe(false);
  });
});
