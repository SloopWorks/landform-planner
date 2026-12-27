import type { Profile } from "./project.ts";

// The /me response exposes methods, never the underlying identity or mailbox.
export const linkProviders = ["google", "apple"] as const;
export type LinkProvider = (typeof linkProviders)[number];
export const isLinkProvider = (id: string): id is LinkProvider => linkProviders.some((key) => key === id);

export interface ProviderOptions {
  googleLoginEnabled?: boolean;
  appleLoginEnabled?: boolean;
  linkedProviders?: LinkProvider[];
}

export interface Me extends ProviderOptions {
  user: Profile | null;
  loginEnabled: boolean;
  access?: "demo" | "full";
  emailLoginEnabled?: boolean;
}
