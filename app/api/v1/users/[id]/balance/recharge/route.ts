import { NextResponse } from 'next/server'
import { ensureTablesExist, pool } from '@/lib/db/client'

export async function POST(
    request: Request,
    { params }: { params: { id: string } }
) {
    let client: Awaited<ReturnType<typeof pool.connect>> | null = null
    let transactionStarted = false

    try {
        let data: unknown
        try {
            data = await request.json()
        } catch {
            return NextResponse.json(
                { error: 'Invalid recharge data' },
                { status: 400 }
            )
        }

        const amount =
            data && typeof data === 'object' && !Array.isArray(data)
                ? (data as Record<string, unknown>).amount
                : undefined

        if (
            typeof amount !== 'number' ||
            !Number.isFinite(amount) ||
            amount <= 0 ||
            amount > 9_999_999_999.999999 ||
            Number(amount.toFixed(6)) !== amount
        ) {
            return NextResponse.json(
                {
                    error: 'Amount must be positive with at most 6 decimal places',
                },
                { status: 400 }
            )
        }

        await ensureTablesExist()
        client = await pool.connect()
        await client.query('BEGIN')
        transactionStarted = true

        const currencyResult = await client.query(
            `SELECT currencies.symbol
             FROM currency_settings AS settings
             JOIN currencies
               ON currencies.code = settings.active_currency_code
             WHERE settings.id = 1
             FOR SHARE OF settings, currencies`
        )
        if (currencyResult.rows.length === 0) {
            throw new Error('Active currency is not configured')
        }

        const result = await client.query(
            `UPDATE users
             SET balance = balance + CAST($1 AS NUMERIC(40, 6))
             WHERE id = $2 AND NOT COALESCE(deleted, FALSE)
             RETURNING id, balance`,
            [amount, params.id]
        )

        if (result.rows.length === 0) {
            await client.query('ROLLBACK')
            transactionStarted = false
            return NextResponse.json(
                { error: 'User does not exist' },
                { status: 404 }
            )
        }

        await client.query('COMMIT')
        transactionStarted = false

        return NextResponse.json({
            success: true,
            currencySymbol: currencyResult.rows[0].symbol,
            user: {
                ...result.rows[0],
                balance: Number(result.rows[0].balance),
            },
        })
    } catch (error) {
        if (client && transactionStarted) {
            try {
                await client.query('ROLLBACK')
            } catch (rollbackError) {
                console.error(
                    'Balance recharge rollback failed:',
                    rollbackError
                )
            }
        }
        console.error('Failed to recharge user balance:', error)
        return NextResponse.json(
            { error: 'Failed to recharge user balance' },
            { status: 500 }
        )
    } finally {
        client?.release()
    }
}
