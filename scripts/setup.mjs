import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { access, writeFile } from "node:fs/promises";
import { hash } from "bcryptjs";
import { runWrangler } from "./wrangler.mjs";

const users = ["creator1", "creator2", "approver1", "lead1"];
try {
  await access(".dev.vars", constants.F_OK);
  console.log("Using existing .dev.vars.");
} catch (error) {
  if (error.code !== "ENOENT") throw error;
  const accounts = await Promise.all(users.map(async username => {
    const password = randomBytes(15).toString("base64url");
    return { username, password, hash: await hash(password, 10) };
  }));
  await writeFile(".dev.vars", accounts.map(a => a.username.toUpperCase() + "_PASSWORD_HASH='" + a.hash + "'").join("\n") + "\n", { mode: 0o600, flag: "wx" });
  await writeFile(".dev.vars.logins", accounts.map(a => a.username + " " + a.password).join("\n") + "\n", { mode: 0o600, flag: "wx" });
  console.log("Local test logins are in .dev.vars.logins.");
}

await runWrangler(["d1", "migrations", "apply", "DB", "--local"]);
