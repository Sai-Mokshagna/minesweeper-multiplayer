import NextAuth from "next-auth";
import Google from "next-auth/providers/google";

export const isGoogleOAuthConfigured = Boolean(
  process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
);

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
    "minesweeper-mp-dev-secret-change-me",
  trustHost: true,
  callbacks: {
    async session({ session }) {
      return session;
    },
  },
});
