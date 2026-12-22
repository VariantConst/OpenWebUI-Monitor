import { NextResponse } from 'next/server'
import { encode } from 'gpt-tokenizer/model/gpt-4'
import {
    ensureTablesExist,
    getDefaultModelPrices,
    lockActiveCurrency,
    withTransaction,
} from '@/lib/db/client'

interface Message {
    role: string
    content: string
    usage?: {
        prompt_tokens?: number
        completion_tokens?: number
    }
}

interface ModelPrice {
    input_price: string | number
    output_price: string | number
    per_msg_price: string | number
}

export async function POST(req: Request) {
    try {
        await ensureTablesExist()
        const data = await req.json()
        const modelId = data.body.model
        const userId = data.user.id
        const userName = data.user.name || 'Unknown User'

        const result = await withTransaction(async (client) => {
            const currency = await lockActiveCurrency(client)

            const modelPriceResult = await client.query(
                `SELECT input_price, output_price, per_msg_price
             FROM model_prices
             WHERE id = $1`,
                [modelId]
            )

            let modelPrice: ModelPrice
            const modelPriceRow = modelPriceResult.rows[0]
            if (modelPriceRow) {
                modelPrice = modelPriceRow
            } else {
                const defaults = getDefaultModelPrices(currency.defaultsFactor)
                if (
                    !Number.isFinite(defaults.input_price) ||
                    defaults.input_price < 0 ||
                    !Number.isFinite(defaults.output_price) ||
                    defaults.output_price < 0
                ) {
                    throw new Error(
                        `Fail to fetch price info of model ${modelId}`
                    )
                }
                modelPrice = {
                    input_price: defaults.input_price,
                    output_price: defaults.output_price,
                    per_msg_price: -1,
                }
            }

            const lastMessage =
                data.body.messages[data.body.messages.length - 1]

            let inputTokens: number
            let outputTokens: number
            if (
                lastMessage.usage?.prompt_tokens !== undefined &&
                lastMessage.usage?.completion_tokens !== undefined
            ) {
                inputTokens = lastMessage.usage.prompt_tokens
                outputTokens = lastMessage.usage.completion_tokens
            } else {
                outputTokens = encode(lastMessage.content).length
                const totalTokens = data.body.messages.reduce(
                    (sum: number, msg: Message) =>
                        sum + encode(msg.content).length,
                    0
                )
                inputTokens = totalTokens - outputTokens
            }

            let totalCost: number
            if (outputTokens === 0) {
                totalCost = 0
                console.log('No charge for zero output tokens')
            } else if (Number(modelPrice.per_msg_price) >= 0) {
                totalCost = Number(modelPrice.per_msg_price)
                console.log(
                    `Using fixed pricing: ${totalCost} (${modelPrice.per_msg_price} per message)`
                )
            } else {
                const inputCost =
                    (inputTokens / 1_000_000) * Number(modelPrice.input_price)
                const outputCost =
                    (outputTokens / 1_000_000) * Number(modelPrice.output_price)
                totalCost = inputCost + outputCost
            }
            totalCost = Number(totalCost.toFixed(6))

            // Refund the matching inlet precharge in the currency it was charged in.
            const prechargeResult = await client.query(
                `DELETE FROM inlet_precharges
             WHERE id = (
                 SELECT id FROM inlet_precharges
                 WHERE user_id = $1 AND model_id = $2
                 ORDER BY id
                 LIMIT 1
                 FOR UPDATE SKIP LOCKED
             )
             RETURNING amount, currency_code`,
                [userId, modelId ?? '']
            )
            let inletCost = 0
            const precharge = prechargeResult.rows[0]
            if (precharge) {
                const rateResult = await client.query(
                    `SELECT usd_rate FROM currencies WHERE code = $1`,
                    [precharge.currency_code]
                )
                const prechargeRate = Number(rateResult.rows[0]?.usd_rate)
                if (!Number.isFinite(prechargeRate) || prechargeRate <= 0) {
                    throw new Error(
                        `Unknown precharge currency ${precharge.currency_code}`
                    )
                }
                inletCost = Number(
                    (
                        (Number(precharge.amount) * currency.usdRate) /
                        prechargeRate
                    ).toFixed(6)
                )
            }
            const actualCost = Number((totalCost - inletCost).toFixed(6))

            const userResult = await client.query(
                `UPDATE users
             SET balance = balance - CAST($1 AS NUMERIC(40, 6))
             WHERE id = $2 AND NOT COALESCE(deleted, FALSE)
             RETURNING balance`,
                [actualCost, userId]
            )

            if (userResult.rows.length === 0) {
                throw new Error('User does not exist')
            }

            const newBalance = Number(userResult.rows[0].balance)

            await client.query(
                `INSERT INTO user_usage_records (
                user_id, nickname, model_name,
                input_tokens, output_tokens, cost, balance_after
             ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
                [
                    userId,
                    userName,
                    modelId,
                    inputTokens,
                    outputTokens,
                    totalCost,
                    newBalance,
                ]
            )

            return {
                success: true,
                inputTokens,
                outputTokens,
                totalCost,
                newBalance,
                currencyCode: currency.code,
                currencySymbol: currency.symbol,
                message: 'Request successful',
            }
        })
        console.log(JSON.stringify(result))

        return NextResponse.json(result)
    } catch (error) {
        console.error('Outlet error:', error)
        return NextResponse.json(
            {
                success: false,
                error:
                    error instanceof Error
                        ? error.message
                        : 'Error processing request',
                error_type:
                    error instanceof Error ? error.name : 'UNKNOWN_ERROR',
            },
            { status: 500 }
        )
    }
}
