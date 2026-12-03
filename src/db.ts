import { Client } from "pg";

export type SqlParam = string | number | null;

export interface Db {
	query<T>(text: string, params?: SqlParam[]): Promise<T[]>;
	close(): Promise<void>;
}

/**
 * A single Postgres connection to Supabase (via Hyperdrive in production).
 * One instance per incoming request: Hyperdrive keeps the real connection
 * pool warm, so connect/close are cheap.
 */
export class PgDb implements Db {
	private constructor(private readonly client: Client) {}

	static async connect(connectionString: string): Promise<PgDb> {
		const client = new Client({ connectionString });
		await client.connect();
		return new PgDb(client);
	}

	async query<T>(text: string, params: SqlParam[] = []): Promise<T[]> {
		const result = await this.client.query(text, params);
		return result.rows as T[];
	}

	async close(): Promise<void> {
		try {
			await this.client.end();
		} catch {
			// closing is best-effort; never fail a response on it
		}
	}
}
