import {
    CurrencyMismatchError,
    ensureTablesExist,
    lockActiveCurrency,
    withTransaction,
} from '@/lib/db/client'
import { NextResponse } from 'next/server'
import { verifyApiToken } from '@/lib/auth'

export async function PUT(
    req: Request,
    { params }: { params: { id: string } }
) {
    const authError = verifyApiToken(req)
    if (authError) {
        return authError
    }

    try {
        const { balance, currencyCode } = await req.json()
        const userId = params.id

        console.log(`Updating balance for user ${userId} to ${balance}`)

        if (typeof balance !== 'number' || !Number.isFinite(balance)) {
            return NextResponse.json(
                { error: 'Balance must be a number' },
                { status: 400 }
            )
        }

        await ensureTablesExist()
        const result = await withTransaction(async (client) => {
            const currency = await lockActiveCurrency(client, currencyCode)
            const updated = await client.query(
                `UPDATE users
                 SET balance = CAST($1 AS NUMERIC(40, 6))
                 WHERE id = $2
                 RETURNING id, email, balance`,
                [balance, userId]
            )
            return { currency, rows: updated.rows }
        })

        if (result.rows.length === 0) {
            return NextResponse.json(
                { error: 'User does not exist' },
                { status: 404 }
            )
        }

        return NextResponse.json({
            ...result.rows[0],
            balance: Number(result.rows[0].balance),
            currencyCode: result.currency.code,
        })
    } catch (error) {
        if (error instanceof CurrencyMismatchError) {
            return NextResponse.json(
                { error: error.message, activeCurrency: error.active },
                { status: 409 }
            )
        }
        console.error('Fail to update user balance:', error)
        return NextResponse.json(
            { error: 'Fail to update user balance' },
            { status: 500 }
        )
    }
}
