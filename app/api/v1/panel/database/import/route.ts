import { NextResponse } from 'next/server'
import { verifyApiToken } from '@/lib/auth'
import { ensureTablesExist, pool } from '@/lib/db/client'

interface BackupCurrency {
    code: string
    name: string
    symbol: string
    usd_rate: string | number
}

export async function POST(request: Request) {
    const authError = verifyApiToken(request)
    if (authError) {
        return authError
    }

    let client: Awaited<ReturnType<typeof pool.connect>> | null = null
    let transactionStarted = false

    try {
        const backup: unknown = await request.json()
        if (!backup || typeof backup !== 'object' || Array.isArray(backup)) {
            return NextResponse.json(
                { success: false, error: 'Invalid import data format' },
                { status: 400 }
            )
        }

        const root = backup as Record<string, unknown>
        const backupData =
            root.data &&
            typeof root.data === 'object' &&
            !Array.isArray(root.data)
                ? (root.data as Record<string, unknown>)
                : null
        if (!root.version || !backupData) {
            return NextResponse.json(
                { success: false, error: 'Invalid import data format' },
                { status: 400 }
            )
        }

        const currencyData = backupData.currencies
        if (
            currencyData !== undefined &&
            (!Array.isArray(currencyData) ||
                currencyData.some((currency) => {
                    if (
                        !currency ||
                        typeof currency !== 'object' ||
                        Array.isArray(currency)
                    ) {
                        return true
                    }

                    const record = currency as Record<string, unknown>
                    const code =
                        typeof record.code === 'string'
                            ? record.code.trim().toUpperCase()
                            : ''
                    const rate =
                        typeof record.usd_rate === 'number' ||
                        typeof record.usd_rate === 'string'
                            ? Number(record.usd_rate)
                            : Number.NaN
                    if (
                        !/^[A-Z][A-Z0-9]{2,9}$/.test(code) ||
                        typeof record.name !== 'string' ||
                        !record.name.trim() ||
                        record.name.length > 100 ||
                        typeof record.symbol !== 'string' ||
                        !record.symbol.trim() ||
                        record.symbol.length > 10 ||
                        !Number.isFinite(rate) ||
                        rate <= 0 ||
                        rate >= 10_000_000_000 ||
                        Number(rate.toFixed(8)) !== rate
                    ) {
                        return true
                    }
                    return code === 'USD' && rate !== 1
                }))
        ) {
            return NextResponse.json(
                { success: false, error: 'Invalid currency data in backup' },
                { status: 400 }
            )
        }

        const currencies = (currencyData || []) as BackupCurrency[]
        const activeCurrencyValue = backupData.active_currency
        if (
            activeCurrencyValue !== undefined &&
            typeof activeCurrencyValue !== 'string'
        ) {
            return NextResponse.json(
                { success: false, error: 'Invalid active currency in backup' },
                { status: 400 }
            )
        }
        const activeCurrency =
            typeof activeCurrencyValue === 'string'
                ? activeCurrencyValue.trim().toUpperCase()
                : 'CNY'
        if (!/^[A-Z][A-Z0-9]{2,9}$/.test(activeCurrency)) {
            return NextResponse.json(
                { success: false, error: 'Invalid active currency in backup' },
                { status: 400 }
            )
        }

        await ensureTablesExist()
        client = await pool.connect()
        await client.query('BEGIN')
        transactionStarted = true

        const settingsLock = await client.query(
            'SELECT id FROM currency_settings WHERE id = 1 FOR UPDATE'
        )
        if (settingsLock.rows.length === 0) {
            throw new Error('Currency settings are not initialized')
        }

        // Lock in the same order the export reads (users, model_prices, user_usage_records) to avoid deadlocks.
        await client.query(
            'LOCK TABLE users, model_prices, user_usage_records, inlet_precharges IN ACCESS EXCLUSIVE MODE'
        )
        await client.query(
            'TRUNCATE TABLE users, model_prices, user_usage_records, inlet_precharges CASCADE'
        )

        for (const currency of currencies) {
            await client.query(
                `INSERT INTO currencies (code, name, symbol, usd_rate)
                 VALUES ($1, $2, $3, $4)
                 ON CONFLICT (code) DO UPDATE
                 SET name = EXCLUDED.name,
                     symbol = EXCLUDED.symbol,
                     usd_rate = EXCLUDED.usd_rate`,
                [
                    currency.code.trim().toUpperCase(),
                    currency.name.trim(),
                    currency.symbol.trim(),
                    Number(currency.usd_rate),
                ]
            )
        }

        const activeCurrencyResult = await client.query(
            `UPDATE currency_settings
             SET active_currency_code = $1
             WHERE id = 1
               AND EXISTS (SELECT 1 FROM currencies WHERE code = $1)`,
            [activeCurrency]
        )
        if (activeCurrencyResult.rowCount === 0) {
            throw new Error('Active currency in backup does not exist')
        }

        const users = Array.isArray(backupData.users) ? backupData.users : []
        for (const value of users) {
            const user = value as Record<string, unknown>
            await client.query(
                `INSERT INTO users (id, email, name, role, balance)
                 VALUES ($1, $2, $3, $4, $5)`,
                [user.id, user.email, user.name, user.role, user.balance]
            )
        }

        const modelPrices = Array.isArray(backupData.model_prices)
            ? backupData.model_prices
            : []
        for (const value of modelPrices) {
            const price = value as Record<string, unknown>
            await client.query(
                `INSERT INTO model_prices (
                    id, name, base_model_id, input_price,
                    output_price, per_msg_price
                 ) VALUES ($1, $2, $3, $4, $5, $6)`,
                [
                    price.id,
                    price.model_name ?? price.name,
                    price.base_model_id ?? null,
                    price.input_price,
                    price.output_price,
                    price.per_msg_price ?? -1,
                ]
            )
        }

        const records = Array.isArray(backupData.user_usage_records)
            ? backupData.user_usage_records
            : []
        for (const value of records) {
            const record = value as Record<string, unknown>
            await client.query(
                `INSERT INTO user_usage_records (
                    user_id, nickname, use_time, model_name,
                    input_tokens, output_tokens, cost, balance_after
                 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
                [
                    record.user_id,
                    record.nickname,
                    record.use_time,
                    record.model_name,
                    record.input_tokens,
                    record.output_tokens,
                    record.cost,
                    record.balance_after,
                ]
            )
        }

        await client.query('COMMIT')
        transactionStarted = false

        return NextResponse.json({
            success: true,
            message: 'Data import successful',
        })
    } catch (error) {
        console.error('Fail to import database:', error)
        if (client && transactionStarted) {
            try {
                await client.query('ROLLBACK')
            } catch (rollbackError) {
                console.error('Database import rollback failed:', rollbackError)
            }
        }
        return NextResponse.json(
            {
                success: false,
                error:
                    error instanceof Error
                        ? error.message
                        : 'Fail to import database',
            },
            { status: 500 }
        )
    } finally {
        client?.release()
    }
}
