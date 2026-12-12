import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  currentUser: vi.fn(), userFindMany: vi.fn(), providerFindMany: vi.fn(),
  redirect: vi.fn((path: string) => { throw new Error(`NEXT_REDIRECT:${path}`); }),
}));

vi.mock("@/lib/auth", () => ({ currentUser: mocks.currentUser }));
vi.mock("@/lib/db", () => ({ db: { user: { findMany: mocks.userFindMany }, provider: { findMany: mocks.providerFindMany } } }));
vi.mock("@/lib/user-management", () => ({ canManageUsers: () => true }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("next/link", () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => React.createElement("a", { href }, children) }));
vi.mock("@/components/AppShell", () => ({ default: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children) }));
vi.mock("./actions", () => ({ createStaff: vi.fn(), resetStaffPassword: vi.fn(), updateStaff: vi.fn() }));

import UserManagementPage from "./page";

function findElements(node: React.ReactNode, predicate: (element: React.ReactElement) => boolean, found: React.ReactElement[] = []): React.ReactElement[] {
  if (Array.isArray(node)) { node.forEach((child) => findElements(child, predicate, found)); return found; }
  if (!React.isValidElement(node)) return found;
  if (predicate(node)) found.push(node);
  findElements((node.props as { children?: React.ReactNode }).children, predicate, found);
  return found;
}

describe("User Management inactive provider mappings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.currentUser.mockResolvedValue({ id: "admin-a", role: "ADMIN", active: true, practiceId: "practice-a", displayName: "Admin", practice: { id: "practice-a", name: "Demo Clinic" } });
    mocks.userFindMany.mockResolvedValue([{
      id: "physician-a", displayName: "Dr. Demo", email: "doctor@example.test", role: "PROVIDER",
      active: true, providerId: "inactive-provider", provider: { displayName: "Dr. Demo" },
    }]);
    mocks.providerFindMany
      .mockResolvedValueOnce([{ id: "active-provider", displayName: "Dr. Active", active: true }])
      .mockResolvedValueOnce([{ id: "inactive-provider", displayName: "Dr. Demo", active: false }]);
  });

  it("includes a linked inactive profile in the edit form so deactivation can retain it", async () => {
    const tree = await UserManagementPage({});
    const providerComponents = findElements(tree, (element) => typeof element.type === "function" && element.type.name === "ProviderSelect");
    expect(providerComponents).toHaveLength(2);
    const createSelectProps = providerComponents[0].props as { providers: Array<{ id: string }> };
    const editComponent = providerComponents[1];
    const editProps = editComponent.props as { providers: Array<{ id: string }> };
    expect(createSelectProps.providers.map((provider) => provider.id)).toEqual(["active-provider"]);
    expect(editProps.providers.map((provider) => provider.id)).toEqual(["active-provider", "inactive-provider"]);

    const label = (editComponent.type as (props: unknown) => React.ReactElement)(editComponent.props);
    const select = findElements(label, (element) => element.type === "select" && (element.props as { name?: string }).name === "providerId")[0];
    expect(select.props).toEqual(expect.objectContaining({ defaultValue: "inactive-provider" }));
    const retainedOption = findElements(label, (element) => element.type === "option" && (element.props as { value?: string }).value === "inactive-provider")[0];
    expect(JSON.stringify((retainedOption.props as { children?: React.ReactNode }).children)).toContain("inactive — retained");
  });
});
