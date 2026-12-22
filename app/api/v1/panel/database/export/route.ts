import { NextResponse } from 'next/server'
import { ensureTablesExist, pool } from '@/lib/db/client'
import { verifyApiToken } from '@/lib/auth'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
    const authError = verifyApiToken(request)
    if (authError) {
        return authError
    }

    let client: Awaited<ReturnType<typeof pool.connect>> | null = null
    let transactionStarted = false

    try {
        await ensureTablesExist()
        client = await pool.connect()
        await client.query(
            'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY'
        )
        transactionStarted = true

        const users = await client.query('SELECT * FROM users ORDER BY id')
        const modelPrices = await client.query(
            'SELECT * FROM model_prices ORDER BY id'
        )
        const records = await client.query(
            'SELECT * FROM user_usage_records ORDER BY id'
        )
        const currencies = await client.query(
            'SELECT code, name, symbol, usd_rate FROM currencies ORDER BY code'
        )
        const currencySettings = await client.query(
            'SELECT active_currency_code FROM currency_settings WHERE id = 1'
        )

        const exportData = {
            version: '1.0',
            timestamp: new Date().toISOString(),
            data: {
                users: users.rows,
                model_prices: modelPrices.rows,
                user_usage_records: records.rows,
                currencies: currencies.rows,
                active_currency: currencySettings.rows[0].active_currency_code,
            },
        }

        await client.query('COMMIT')
        transactionStarted = false

        const headers = new Headers()
        headers.set('Content-Type', 'application/json')
        headers.set(
            'Content-Disposition',
            `attachment; filename=openwebui_monitor_backup_${
                new Date().toISOString().split('T')[0]
            }.json`
        )

        return new Response(JSON.stringify(exportData, null, 2), { headers })
    } catch (error) {
        console.error('Fail to export database:', error)
        if (client && transactionStarted) {
            try {
                await client.query('ROLLBACK')
            } catch (rollbackError) {
                console.error('Database export rollback failed:', rollbackError)
            }
        }
        return NextResponse.json(
            { error: 'Fail to export database' },
            { status: 500 }
        )
    } finally {
        client?.release()
    }
}
