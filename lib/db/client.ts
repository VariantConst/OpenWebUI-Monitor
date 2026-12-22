import { createClient } from '@vercel/postgres'
import { Pool } from 'pg'

const isVercel = process.env.VERCEL === '1'

let vercelPool: {
    client: ReturnType<typeof createClient>
    isConnected: boolean
} | null = null
let pgPool: Pool | null = null

async function getVercelClient() {
    if (!vercelPool) {
        vercelPool = {
            client: createClient(),
            isConnected: false,
        }
    }

    if (!vercelPool.isConnected) {
        try {
            await vercelPool.client.connect()
            vercelPool.isConnected = true
        } catch (error) {
            console.error('Vercel DB connection error:', error)
            throw error
        }
    }

    return vercelPool.client
}

function getClient() {
    if (isVercel) {
        return getVercelClient()
    } else {
        if (!pgPool) {
            const config = {
                host: process.env.POSTGRES_HOST || 'db',
                user: process.env.POSTGRES_USER || 'postgres',
                password: process.env.POSTGRES_PASSWORD,
                database: process.env.POSTGRES_DATABASE || 'openwebui_monitor',
                port: parseInt(process.env.POSTGRES_PORT || '5432'),
                max: 20,
                idleTimeoutMillis: 30000,
                connectionTimeoutMillis: 30000,
                statement_timeout: 30000,
            }

            if (process.env.POSTGRES_URL) {
                pgPool = new Pool({
                    connectionString: process.env.POSTGRES_URL,
                    ssl: {
                        rejectUnauthorized: false,
                    },
                    max: 20,
                    idleTimeoutMillis: 30000,
                    connectionTimeoutMillis: 30000,
                    statement_timeout: 30000,
                })
            } else {
                pgPool = new Pool(config)
            }

            pgPool.on('error', (err) => {
                console.error('Unexpected error on idle client', err)
                process.exit(-1)
            })
        }
        return pgPool
    }
}

type CommonQueryResult<T = any> = {
    rows: T[]
    rowCount: number
}

export async function query<T = any>(
    text: string,
    params?: any[]
): Promise<CommonQueryResult<T>> {
    const client = await getClient()
    const startTime = Date.now()

    if (isVercel) {
        try {
            const result = await (
                client as ReturnType<typeof createClient>
            ).query({
                text,
                values: params || [],
            })
            return {
                rows: result.rows,
                rowCount: result.rowCount || 0,
            }
        } catch (error) {
            console.error('[DB Query Error]', error)
            if (vercelPool) {
                vercelPool.isConnected = false
            }
            throw error
        }
    } else {
        let pgClient
        try {
            pgClient = await (client as Pool).connect()
            const result = await pgClient.query(text, params)
            return {
                rows: result.rows,
                rowCount: result.rowCount || 0,
            }
        } catch (error) {
            console.error('[DB Query Error]', error)
            console.error(`Query text: ${text}`)
            console.error(`Query params:`, params)
            throw error
        } finally {
            if (pgClient) {
                pgClient.release()
            }
        }
    }
}

if (typeof window === 'undefined') {
    process.on('SIGTERM', async () => {
        console.log('SIGTERM received, closing database connections')
        if (pgPool) {
            await pgPool.end()
        }
        if (vercelPool?.client) {
            await vercelPool.client.end()
            vercelPool.isConnected = false
        }
    })
}

export { getClient }

let tablesInitialization: Promise<void> | null = null

// Schema checks run once per instance so billing requests do not repeat DDL.
export function ensureTablesExist(): Promise<void> {
    if (!tablesInitialization) {
        tablesInitialization = initializeTables().catch((error) => {
            tablesInitialization = null
            throw error
        })
    }
    return tablesInitialization
}

async function initializeTables() {
    try {
        const usersTableExists = await query(`
      SELECT EXISTS (
        SELECT FROM information_schema.tables 
        WHERE table_name = 'users'
      );
    `)

        if (!usersTableExists.rows[0].exists) {
            await query(`
        CREATE TABLE IF NOT EXISTS users (
          id TEXT PRIMARY KEY,
          email TEXT NOT NULL,
          name TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'user',
          balance NUMERIC(40, 6) NOT NULL DEFAULT 0,
          created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
          deleted BOOLEAN DEFAULT FALSE
        );
      `)
        } else {
            try {
                await query(`
          DO $$
          BEGIN
            IF NOT EXISTS (
              SELECT 1 FROM information_schema.columns
              WHERE table_schema = current_schema()
                AND table_name = 'users'
                AND column_name = 'deleted'
            ) THEN
              ALTER TABLE users
                ADD COLUMN IF NOT EXISTS deleted BOOLEAN DEFAULT FALSE;
            END IF;
          END $$;
        `)
            } catch (error) {
                console.error(
                    'Error adding deleted column to users table:',
                    error
                )
            }
        }

        const modelPricesTableExists = await query(`
      SELECT EXISTS (
        SELECT FROM information_schema.tables 
        WHERE table_name = 'model_prices'
      );
    `)

        const defaultInputPrice = parseFloat(
            process.env.DEFAULT_MODEL_INPUT_PRICE || '60'
        )
        const defaultOutputPrice = parseFloat(
            process.env.DEFAULT_MODEL_OUTPUT_PRICE || '60'
        )
        const defaultPerMsgPrice = parseFloat(
            process.env.DEFAULT_MODEL_PER_MSG_PRICE || '-1'
        )

        if (!modelPricesTableExists.rows[0].exists) {
            await query(`
        CREATE TABLE IF NOT EXISTS model_prices (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          base_model_id TEXT,
          input_price NUMERIC(40, 6) DEFAULT ${defaultInputPrice},
          output_price NUMERIC(40, 6) DEFAULT ${defaultOutputPrice},
          per_msg_price NUMERIC(40, 6) DEFAULT ${defaultPerMsgPrice},
          updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
        );
      `)
        } else {
            const existingColumns = await query<{ column_name: string }>(
                `SELECT column_name FROM information_schema.columns
                 WHERE table_schema = current_schema()
                   AND table_name = 'model_prices'
                   AND column_name IN ('per_msg_price', 'base_model_id', 'updated_at')`
            )
            if (existingColumns.rows.length < 3) {
                await query(`
          ALTER TABLE model_prices
            ADD COLUMN IF NOT EXISTS per_msg_price NUMERIC(40, 6) DEFAULT ${defaultPerMsgPrice},
            ADD COLUMN IF NOT EXISTS base_model_id TEXT,
            ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP;
        `)
            }
        }

        const userUsageRecordsTableExists = await query(`
      SELECT EXISTS (
        SELECT FROM information_schema.tables 
        WHERE table_name = 'user_usage_records'
      );
    `)

        if (!userUsageRecordsTableExists.rows[0].exists) {
            await query(`
        CREATE TABLE IF NOT EXISTS user_usage_records (
          id SERIAL PRIMARY KEY,
          user_id TEXT NOT NULL,
          nickname VARCHAR(255) NOT NULL,
          use_time TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
          model_name VARCHAR(255) NOT NULL,
          input_tokens INTEGER NOT NULL,
          output_tokens INTEGER NOT NULL,
          cost NUMERIC(40, 6) NOT NULL,
          balance_after NUMERIC(40, 6) NOT NULL,
          FOREIGN KEY (user_id) REFERENCES users(id)
        );
      `)
        }

        await query(`
        CREATE TABLE IF NOT EXISTS currencies (
          code VARCHAR(10) PRIMARY KEY,
          name VARCHAR(100) NOT NULL,
          symbol VARCHAR(10) NOT NULL,
          usd_rate NUMERIC(18, 8) NOT NULL CHECK (usd_rate > 0),
          CONSTRAINT currencies_usd_rate_unit_check
            CHECK (UPPER(BTRIM(code)) <> 'USD' OR usd_rate = 1)
        );
    `)

        await query(`
        INSERT INTO currencies (code, name, symbol, usd_rate)
        VALUES
          ('USD', 'US Dollar', '$', 1),
          ('CNY', 'Chinese Yuan', '¥', 7.2)
        ON CONFLICT (code) DO NOTHING;
    `)

        await query(`
        CREATE TABLE IF NOT EXISTS currency_settings (
          id SMALLINT PRIMARY KEY CHECK (id = 1),
          active_currency_code VARCHAR(10) NOT NULL REFERENCES currencies(code)
        );
    `)

        await query(`
        INSERT INTO currency_settings (id, active_currency_code)
        VALUES (1, 'CNY')
        ON CONFLICT (id) DO NOTHING;
    `)

        await query(`
        CREATE TABLE IF NOT EXISTS inlet_precharges (
          id BIGSERIAL PRIMARY KEY,
          user_id TEXT NOT NULL,
          model_id TEXT NOT NULL,
          amount NUMERIC(40, 6) NOT NULL,
          currency_code VARCHAR(10) NOT NULL REFERENCES currencies(code),
          created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
        );
    `)

        await query(`
        CREATE INDEX IF NOT EXISTS inlet_precharges_user_model_idx
          ON inlet_precharges (user_id, model_id, id);
    `)

        await query(`
        DO $$
        BEGIN
          PERFORM pg_advisory_xact_lock(983701, 1);

          UPDATE currencies
          SET usd_rate = 1
          WHERE UPPER(BTRIM(code)) = 'USD' AND usd_rate <> 1;

          IF NOT EXISTS (
            SELECT 1
            FROM pg_constraint
            WHERE conname = 'currencies_usd_rate_unit_check'
              AND conrelid = 'currencies'::regclass
          ) THEN
            ALTER TABLE currencies
              ADD CONSTRAINT currencies_usd_rate_unit_check
                CHECK (UPPER(BTRIM(code)) <> 'USD' OR usd_rate = 1);
          END IF;

          IF EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = current_schema()
              AND table_name = 'users'
              AND column_name = 'balance'
              AND (numeric_precision < 40 OR numeric_scale < 6)
          ) THEN
            ALTER TABLE users ALTER COLUMN balance TYPE NUMERIC(40, 6);
          END IF;

          IF EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = current_schema()
              AND table_name = 'model_prices'
              AND column_name IN ('input_price', 'output_price', 'per_msg_price')
              AND (numeric_precision < 40 OR numeric_scale < 6)
          ) THEN
            ALTER TABLE model_prices
              ALTER COLUMN input_price TYPE NUMERIC(40, 6),
              ALTER COLUMN output_price TYPE NUMERIC(40, 6),
              ALTER COLUMN per_msg_price TYPE NUMERIC(40, 6);
          END IF;

          IF EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = current_schema()
              AND table_name = 'user_usage_records'
              AND column_name IN ('cost', 'balance_after')
              AND (numeric_precision < 40 OR numeric_scale < 6)
          ) THEN
            ALTER TABLE user_usage_records
              ALTER COLUMN cost TYPE NUMERIC(40, 6),
              ALTER COLUMN balance_after TYPE NUMERIC(40, 6);
          END IF;
        END $$;
    `)

        console.log('Database tables initialized successfully')
    } catch (error) {
        console.error('Failed to initialize database tables:', error)
        throw error
    }
}

export async function initDatabase() {
    try {
        await ensureTablesExist()
        console.log('Database initialized successfully')
    } catch (error) {
        console.error('Failed to initialize database:', error)
        throw error
    }
}

export interface ModelPrice {
    id: string
    name: string
    input_price: number
    output_price: number
    per_msg_price: number
    updated_at: Date
}

export interface UserUsageRecord {
    id: number
    userId: number
    nickname: string
    useTime: Date
    modelName: string
    inputTokens: number
    outputTokens: number
    cost: number
    balanceAfter: number
}

export async function getOrCreateModelPrices(
    models: Array<{ id: string; name: string; base_model_id?: string }>
): Promise<{ currency: ActiveCurrencyLock; prices: ModelPrice[] }> {
    try {
        return await withTransaction(async (client) => {
            const currency = await lockActiveCurrency(client)
            const defaults = getDefaultModelPrices(currency.defaultsFactor)

            const modelIds = models.map((m) => m.id)
            const baseModelIds = models
                .map((m) => m.base_model_id)
                .filter((id) => id)

            const existingModelsResult = await client.query(
                `SELECT * FROM model_prices WHERE id = ANY($1::text[])`,
                [modelIds]
            )
            const baseModelsResult = await client.query(
                `SELECT * FROM model_prices WHERE id = ANY($1::text[])`,
                [baseModelIds]
            )

            const existingModels = new Map(
                existingModelsResult.rows.map((row) => [row.id, row])
            )
            const baseModels = new Map(
                baseModelsResult.rows.map((row) => [row.id, row])
            )

            for (const model of models) {
                if (existingModels.has(model.id)) {
                    await client.query(
                        `UPDATE model_prices SET name = $2 WHERE id = $1`,
                        [model.id, model.name]
                    )
                    continue
                }

                const baseModel = model.base_model_id
                    ? baseModels.get(model.base_model_id)
                    : null

                await client.query(
                    `INSERT INTO model_prices (id, name, input_price, output_price, per_msg_price)
                     VALUES ($1, $2, $3, $4, $5)
                     ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name`,
                    [
                        model.id,
                        model.name,
                        baseModel?.input_price ?? defaults.input_price,
                        baseModel?.output_price ?? defaults.output_price,
                        baseModel?.per_msg_price ?? defaults.per_msg_price,
                    ]
                )
            }

            const updatedModelsResult = await client.query(
                `SELECT * FROM model_prices WHERE id = ANY($1::text[])`,
                [modelIds]
            )

            return {
                currency,
                prices: updatedModelsResult.rows.map((row) => ({
                    id: row.id,
                    name: row.name,
                    input_price: Number(row.input_price),
                    output_price: Number(row.output_price),
                    per_msg_price: Number(row.per_msg_price),
                    updated_at: row.updated_at,
                })),
            }
        })
    } catch (error) {
        console.error('Error in getOrCreateModelPrices:', error)
        throw error
    }
}

export async function updateModelPrice(
    client: DbClient,
    id: string,
    input_price: number,
    output_price: number,
    per_msg_price: number
): Promise<ModelPrice | null> {
    const result = await client.query(
        `UPDATE model_prices
         SET
           input_price = CAST($2 AS NUMERIC(40,6)),
           output_price = CAST($3 AS NUMERIC(40,6)),
           per_msg_price = CAST($4 AS NUMERIC(40,6)),
           updated_at = CURRENT_TIMESTAMP
         WHERE id = $1
         RETURNING *`,
        [id, input_price, output_price, per_msg_price]
    )

    const row = result.rows[0]
    if (!row) {
        return null
    }
    return {
        id: row.id,
        name: row.name,
        input_price: Number(row.input_price),
        output_price: Number(row.output_price),
        per_msg_price: Number(row.per_msg_price),
        updated_at: row.updated_at,
    }
}

export async function updateUserBalance(userId: string, balance: number) {
    try {
        const result = await query(
            `UPDATE users
       SET balance = $2
       WHERE id = $1
       RETURNING id, email, balance`,
            [userId, balance]
        )

        return result.rows[0]
    } catch (error) {
        console.error('Error in updateUserBalance:', error)
        throw error
    }
}

export interface DbClient {
    query: (
        text: string,
        params?: unknown[]
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ) => Promise<{ rows: any[]; rowCount: number | null }>
    release: () => void
}

export const pool = {
    // Each lease owns its physical connection so concurrent transactions never share one.
    connect: async (): Promise<DbClient> => {
        if (isVercel) {
            const client = createClient()
            await client.connect()
            return {
                query: (text: string, params?: unknown[]) =>
                    client.query({ text, values: params || [] }),
                release: () => {
                    client.end().catch((error) => {
                        console.error('Failed to close DB connection:', error)
                    })
                },
            }
        }
        return (pgPool || (getClient() as Pool)).connect()
    },
    query: async (text: string, params?: any[]) => {
        if (isVercel) {
            const client = await getVercelClient()
            return client.query({
                text,
                values: params || [],
            })
        } else {
            return (pgPool || (getClient() as Pool)).query(text, params)
        }
    },
    end: async () => {
        if (isVercel) {
            if (vercelPool?.client) {
                await vercelPool.client.end()
                vercelPool.isConnected = false
            }
        } else if (pgPool) {
            await pgPool.end()
        }
    },
}

export async function withTransaction<T>(
    fn: (client: DbClient) => Promise<T>,
    begin = 'BEGIN'
): Promise<T> {
    const client = await pool.connect()
    let transactionStarted = false

    try {
        await client.query(begin)
        transactionStarted = true
        const result = await fn(client)
        await client.query('COMMIT')
        transactionStarted = false
        return result
    } catch (error) {
        if (transactionStarted) {
            try {
                await client.query('ROLLBACK')
            } catch (rollbackError) {
                console.error('Transaction rollback failed:', rollbackError)
            }
        }
        throw error
    } finally {
        client.release()
    }
}

export class CurrencyMismatchError extends Error {
    constructor(
        readonly expected: string,
        readonly active: string
    ) {
        super(
            `Amounts were submitted in ${expected}, but the active currency is ${active}`
        )
        this.name = 'CurrencyMismatchError'
    }
}

export interface ActiveCurrencyLock {
    code: string
    symbol: string
    usdRate: number
    // Multiplier from DEFAULT_PRICE_CURRENCY amounts (env defaults) to the active currency.
    defaultsFactor: number
}

export function getDefaultPriceCurrency() {
    return (process.env.DEFAULT_PRICE_CURRENCY || 'CNY').trim().toUpperCase()
}

// Holding this lock for the whole transaction blocks currency switches while monetary data is read or written.
export async function lockActiveCurrency(
    client: DbClient,
    expectedCurrencyCode?: unknown
): Promise<ActiveCurrencyLock> {
    const result = await client.query(
        `SELECT active_currency.code,
                active_currency.symbol,
                active_currency.usd_rate,
                defaults_currency.usd_rate AS defaults_rate
         FROM currency_settings AS settings
         JOIN currencies AS active_currency
           ON active_currency.code = settings.active_currency_code
         LEFT JOIN currencies AS defaults_currency
           ON defaults_currency.code = $1
         WHERE settings.id = 1
         FOR SHARE OF settings, active_currency`,
        [getDefaultPriceCurrency()]
    )

    const row = result.rows[0]
    if (!row) {
        throw new Error('Active currency is not configured')
    }

    const usdRate = Number(row.usd_rate)
    let defaultsFactor = 1
    if (row.defaults_rate === null || row.defaults_rate === undefined) {
        console.warn(
            `DEFAULT_PRICE_CURRENCY ${getDefaultPriceCurrency()} does not exist; default amounts use the active currency`
        )
    } else {
        defaultsFactor = usdRate / Number(row.defaults_rate)
    }

    if (
        expectedCurrencyCode !== undefined &&
        expectedCurrencyCode !== null &&
        String(expectedCurrencyCode).trim().toUpperCase() !== row.code
    ) {
        throw new CurrencyMismatchError(
            String(expectedCurrencyCode).trim().toUpperCase(),
            row.code
        )
    }

    return { code: row.code, symbol: row.symbol, usdRate, defaultsFactor }
}

// Runs read-only queries in one snapshot so amounts and their currency always match.
export async function withCurrencySnapshot<T>(
    fn: (client: DbClient) => Promise<T>
): Promise<{ currencyCode: string; result: T }> {
    return withTransaction(async (client) => {
        const currency = await client.query(
            `SELECT active_currency_code FROM currency_settings WHERE id = 1`
        )
        if (!currency.rows[0]) {
            throw new Error('Active currency is not configured')
        }
        return {
            currencyCode: currency.rows[0].active_currency_code as string,
            result: await fn(client),
        }
    }, 'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
}

export function convertDefaultAmount(amount: number, factor: number) {
    return Number((amount * factor).toFixed(6))
}

export function getDefaultModelPrices(factor: number) {
    const input = parseFloat(process.env.DEFAULT_MODEL_INPUT_PRICE || '60')
    const output = parseFloat(process.env.DEFAULT_MODEL_OUTPUT_PRICE || '60')
    const perMsg = parseFloat(process.env.DEFAULT_MODEL_PER_MSG_PRICE || '-1')

    return {
        input_price: convertDefaultAmount(input, factor),
        output_price: convertDefaultAmount(output, factor),
        per_msg_price:
            perMsg >= 0 ? convertDefaultAmount(perMsg, factor) : perMsg,
    }
}
