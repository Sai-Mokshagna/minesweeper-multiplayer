import crypto from "node:crypto";
import NextAuth from "next-auth";
import Google from "next-auth/providers/google";

export const isGoogleOAuthConfigured = Boolean(
  process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
);

// Per-process ephemeral fallback when no static secret is configured and OAuth is disabled
const ephemeralSecretFallback =
  process.env.NODE_ENV !== "production" || !isGoogleOAuthConfigured
    ? crypto.randomBytes(32).toString("hex")
    : undefined;

export const { handlers, signIn, signOut, auth } = NextAuth({
  providers: isGoogleOAuthConfigured
    ? [
        Google({
          clientId: process.env.GOOGLE_CLIENT_ID!,
          clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
        }),
      ]
    : [],
  secret:
    process.env.AUTH_SECRET ||
    process.env.NEXTAUTH_SECRET ||
    ephemeralSecretFallback,
  trustHost: process.env.AUTH_TRUST_HOST !== "false",
  callbacks: {
    async session({ session }) {
      return session;
    },
  },
});
