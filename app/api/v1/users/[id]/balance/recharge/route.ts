import { NextResponse } from 'next/server'
import {
    CurrencyMismatchError,
    ensureTablesExist,
    lockActiveCurrency,
    withTransaction,
} from '@/lib/db/client'

export async function POST(
    request: Request,
    { params }: { params: { id: string } }
) {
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

        const body =
            data && typeof data === 'object' && !Array.isArray(data)
                ? (data as Record<string, unknown>)
                : {}
        const amount = body.amount
        const currencyCode = body.currencyCode
        if (
            currencyCode !== undefined &&
            (typeof currencyCode !== 'string' ||
                !/^[A-Za-z][A-Za-z0-9]{2,9}$/.test(currencyCode.trim()))
        ) {
            return NextResponse.json(
                { error: 'Invalid currency code' },
                { status: 400 }
            )
        }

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
        const result = await withTransaction(async (client) => {
            const currency = await lockActiveCurrency(client, currencyCode)
            const updated = await client.query(
                `UPDATE users
                 SET balance = balance + CAST($1 AS NUMERIC(40, 6))
                 WHERE id = $2 AND NOT COALESCE(deleted, FALSE)
                 RETURNING id, balance`,
                [amount, params.id]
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
            success: true,
            currencyCode: result.currency.code,
            currencySymbol: result.currency.symbol,
            user: {
                ...result.rows[0],
                balance: Number(result.rows[0].balance),
            },
        })
    } catch (error) {
        if (error instanceof CurrencyMismatchError) {
            return NextResponse.json(
                { error: error.message, activeCurrency: error.active },
                { status: 409 }
            )
        }
        console.error('Failed to recharge user balance:', error)
        return NextResponse.json(
            { error: 'Failed to recharge user balance' },
            { status: 500 }
        )
    }
}
