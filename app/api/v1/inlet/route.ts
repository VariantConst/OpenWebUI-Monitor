import { NextResponse } from 'next/server'
import {
    convertDefaultAmount,
    ensureTablesExist,
    lockActiveCurrency,
    withTransaction,
} from '@/lib/db/client'
import { getModelInletCost } from '@/lib/utils/inlet-cost'

export async function POST(req: Request) {
    try {
        const data = await req.json()
        await ensureTablesExist()
        const userData = data.user
        const modelId = data.body?.model

        const result = await withTransaction(async (client) => {
            const currency = await lockActiveCurrency(client)
            const initialBalance = convertDefaultAmount(
                Number(process.env.INIT_BALANCE || '0') || 0,
                currency.defaultsFactor
            )

            const userResult = await client.query(
                `INSERT INTO users (id, email, name, role, balance)
                 VALUES ($1, $2, $3, $4, CAST($5 AS NUMERIC(40, 6)))
                 ON CONFLICT (id) DO UPDATE
                 SET email = EXCLUDED.email, name = EXCLUDED.name
                 RETURNING id, balance, deleted`,
                [
                    userData.id,
                    userData.email,
                    userData.name,
                    userData.role || 'user',
                    initialBalance,
                ]
            )
            const user = userResult.rows[0]

            if (user.deleted) {
                return { deleted: true as const }
            }

            const inletCost = convertDefaultAmount(
                getModelInletCost(modelId),
                currency.defaultsFactor
            )
            let balance = Number(user.balance)

            if (inletCost > 0) {
                const updated = await client.query(
                    `UPDATE users
                     SET balance = balance - CAST($1 AS NUMERIC(40, 6))
                     WHERE id = $2 AND NOT COALESCE(deleted, FALSE)
                     RETURNING balance`,
                    [inletCost, user.id]
                )
                if (updated.rows.length === 0) {
                    throw new Error('Failed to update user balance')
                }
                balance = Number(updated.rows[0].balance)

                await client.query(
                    `INSERT INTO inlet_precharges (user_id, model_id, amount, currency_code)
                     VALUES ($1, $2, CAST($3 AS NUMERIC(40, 6)), $4)`,
                    [user.id, modelId ?? '', inletCost, currency.code]
                )
            }

            return {
                deleted: false as const,
                balance,
                inletCost,
                currency,
            }
        })

        if (result.deleted) {
            return NextResponse.json({
                success: true,
                balance: -1,
                message: 'Request successful',
            })
        }

        return NextResponse.json({
            success: true,
            balance: result.balance,
            currencyCode: result.currency.code,
            currencySymbol: result.currency.symbol,
            ...(result.inletCost > 0 ? { inlet_cost: result.inletCost } : {}),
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
