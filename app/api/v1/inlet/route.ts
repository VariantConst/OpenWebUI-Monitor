import { NextResponse } from 'next/server'
import { getOrCreateUser } from '@/lib/db/users'
import { ensureTablesExist, query } from '@/lib/db/client'
import { getModelInletCost } from '@/lib/utils/inlet-cost'

export async function POST(req: Request) {
    try {
        const data = await req.json()
        await ensureTablesExist()
        const user = await getOrCreateUser(data.user)
        const modelId = data.body?.model

        if (user.deleted) {
            return NextResponse.json({
                success: true,
                balance: -1,
                message: 'Request successful',
            })
        }

        const inletCost = getModelInletCost(modelId)

        if (inletCost > 0) {
            const userResult = await query(
                `UPDATE users 
         SET balance = balance - CAST($1 AS NUMERIC(40, 6))
         WHERE id = $2 AND NOT COALESCE(deleted, FALSE)
         RETURNING balance`,
                [inletCost, user.id]
            )

            if (userResult.rows.length === 0) {
                throw new Error('Failed to update user balance')
            }

        }

        const balanceResult = await query(
            `SELECT users.balance, currencies.symbol AS currency_symbol
             FROM users
             JOIN currency_settings AS settings ON settings.id = 1
             JOIN currencies
               ON currencies.code = settings.active_currency_code
             WHERE users.id = $1`,
            [user.id]
        )
        if (balanceResult.rows.length === 0) {
            throw new Error('Active currency is not configured')
        }

        return NextResponse.json({
            success: true,
            balance: Number(balanceResult.rows[0].balance),
            currencySymbol: balanceResult.rows[0].currency_symbol,
            ...(inletCost > 0 ? { inlet_cost: inletCost } : {}),
            message: 'Request successful',
        })
    } catch (error) {
        console.error('Inlet error:', error)
        return NextResponse.json(
            {
                success: false,
                error:
                    error instanceof Error
                        ? error.message
                        : 'Error dealing with request',
                error_type:
                    error instanceof Error ? error.name : 'UNKNOWN_ERROR',
            },
            { status: 500 }
        )
    }
}
