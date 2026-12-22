import { NextResponse } from 'next/server'
import { encode } from 'gpt-tokenizer/model/gpt-4'
import { Pool, PoolClient } from 'pg'
import { createClient, type QueryResultRow } from '@vercel/postgres'
import { getClient, ensureTablesExist } from '@/lib/db/client'
import { getModelInletCost } from '@/lib/utils/inlet-cost'

const isVercel = process.env.VERCEL === '1'

interface Message {
    role: string
    content: string
    usage?: {
        prompt_tokens?: number
        completion_tokens?: number
    }
}

type TransactionClient = ReturnType<typeof createClient> | PoolClient
type CurrencyRow = QueryResultRow & { symbol: string }
interface ModelPrice {
    input_price: string | number
    output_price: string | number
    per_msg_price: string | number
}
type ModelPriceRow = QueryResultRow & ModelPrice
type BalanceRow = QueryResultRow & { balance: string | number }

function queryTransaction<T extends QueryResultRow>(
    client: TransactionClient,
    text: string,
    values: (string | number | boolean | null | undefined)[] = []
) {
    if (isVercel) {
        return (client as ReturnType<typeof createClient>).query<T>({
            text,
            values,
        })
    }
    return (client as PoolClient).query<T>(text, values)
}

export async function POST(req: Request) {
    let pgClient: TransactionClient | null = null
    let transactionStarted = false

    try {
        await ensureTablesExist()
        const data = await req.json()
        const modelId = data.body.model
        const userId = data.user.id
        const userName = data.user.name || 'Unknown User'

        const client = await getClient()
        pgClient = isVercel
            ? (client as ReturnType<typeof createClient>)
            : await (client as Pool).connect()

        await queryTransaction(pgClient, 'BEGIN')
        transactionStarted = true

        const currencyResult = await queryTransaction<CurrencyRow>(
            pgClient,
            `SELECT active_currency.symbol
             FROM currency_settings AS settings
             JOIN currencies AS active_currency
               ON active_currency.code = settings.active_currency_code
             WHERE settings.id = 1
             FOR SHARE OF settings, active_currency`
        )
        const currency = currencyResult.rows[0]
        if (!currency) {
            throw new Error('Active currency is not configured')
        }

        const modelPriceResult = await queryTransaction<ModelPriceRow>(
            pgClient,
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
            const inputPrice = parseFloat(
                process.env.DEFAULT_MODEL_INPUT_PRICE || '60'
            )
            const outputPrice = parseFloat(
                process.env.DEFAULT_MODEL_OUTPUT_PRICE || '60'
            )
            if (
                !Number.isFinite(inputPrice) ||
                inputPrice < 0 ||
                !Number.isFinite(outputPrice) ||
                outputPrice < 0
            ) {
                throw new Error(`Fail to fetch price info of model ${modelId}`)
            }
            modelPrice = {
                input_price: inputPrice,
                output_price: outputPrice,
                per_msg_price: -1,
            }
        }

        const lastMessage = data.body.messages[data.body.messages.length - 1]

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
                (sum: number, msg: Message) => sum + encode(msg.content).length,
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

        const inletCost = getModelInletCost(modelId)
        const actualCost = Number((totalCost - inletCost).toFixed(6))

        const userResult = await queryTransaction<BalanceRow>(
            pgClient,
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

        await queryTransaction(
            pgClient,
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

        await queryTransaction(pgClient, 'COMMIT')
        transactionStarted = false

        const result = {
            success: true,
            inputTokens,
            outputTokens,
            totalCost,
            newBalance,
            currencySymbol: currency.symbol,
            message: 'Request successful',
        }
        console.log(JSON.stringify(result))

        return NextResponse.json(result)
    } catch (error) {
        if (pgClient && transactionStarted) {
            try {
                await queryTransaction(pgClient, 'ROLLBACK')
            } catch (rollbackError) {
                console.error('Outlet rollback error:', rollbackError)
            }
        }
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
    } finally {
        if (!isVercel && pgClient && 'release' in pgClient) {
            pgClient.release()
        }
    }
}
