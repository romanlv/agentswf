// A client that reads its setting when it loads, and throws without it.
const key = process.env.FIXTURE_CLIENT_KEY;
if (!key) throw new Error("FIXTURE_CLIENT_KEY is not set");

export async function send(text: string): Promise<string> {
  return `sent for real with ${key}: ${text}`;
}
