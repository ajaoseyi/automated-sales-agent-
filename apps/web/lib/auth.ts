import "server-only";
import { betterAuth } from "better-auth";
import { magicLink } from "better-auth/plugins";
import { nextCookies } from "better-auth/next-js";
import { getPool } from "./db";
import { sendEmail } from "./email";

function build() {
  return betterAuth({
  database: getPool(),
  secret: process.env.BETTER_AUTH_SECRET,
  baseURL: process.env.BETTER_AUTH_URL ?? process.env.APP_URL,
  emailAndPassword: { enabled: false },
  session: { expiresIn: 60 * 60 * 24 * 7, updateAge: 60 * 60 * 24 },
  plugins: [
    magicLink({
      expiresIn: 60 * 10,
      sendMagicLink: async ({ email, url }) => {
        await sendEmail({
          to: email,
          subject: "Your sign-in link",
          text: `Sign in to the Sales Agent dashboard:\n${url}\n\nThis link expires in 10 minutes. If you didn't ask for it, ignore this email.`,
          html: `<p>Sign in to the Sales Agent dashboard:</p><p><a href="${url}">Sign in</a></p><p>This link expires in 10 minutes. If you didn't ask for it, ignore this email.</p>`,
        });
      },
    }),
    // TODO(auth): phone / WhatsApp one-time-code login. Not built in the demo.
    nextCookies(), // must be last
  ],
});
}

type Auth = ReturnType<typeof build>;
let _auth: Auth | undefined;
/** Better Auth instance, created on first request (not at build time). */
export function getAuth(): Auth {
  return (_auth ??= build());
}
