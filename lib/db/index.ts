import {
    ensureTablesExist as ensureClientTablesExist,
    query,
} from './client'
import { ensureUserTableExists } from './users'
import { ModelPrice } from './client'

export async function ensureTablesExist() {
    await ensureClientTablesExist()
    await ensureUserTableExists()
}

export async function getOrCreateModelPrice(
    id: string,
    name: string
): Promise<ModelPrice> {
    try {
        const defaultPerMsgPrice = parseFloat(
            process.env.DEFAULT_MODEL_PER_MSG_PRICE || '-1'
        )

        const result = await query(
            `INSERT INTO model_prices (id, model_name, per_msg_price, updated_at)
       VALUES ($1, $2, CAST($3 AS NUMERIC(40, 6)), CURRENT_TIMESTAMP)
       ON CONFLICT (id) DO UPDATE 
       SET model_name = $2, updated_at = CURRENT_TIMESTAMP
       RETURNING *`,
            [id, name, defaultPerMsgPrice]
        )

        return {
            id: result.rows[0].id,
            name: result.rows[0].model_name,
            input_price: Number(result.rows[0].input_price),
            output_price: Number(result.rows[0].output_price),
            per_msg_price: Number(result.rows[0].per_msg_price),
            updated_at: result.rows[0].updated_at,
        }
    } catch (error: any) {
        console.error('Error in getOrCreateModelPrice:', error)
        if (error.message.includes('Connection terminated unexpectedly')) {
            console.log('Retrying database connection...')
            await new Promise((resolve) => setTimeout(resolve, 1000))
            return getOrCreateModelPrice(id, name)
        }
        throw error
    }
}

export {
    getUsers,
    getOrCreateUser,
    updateUserBalance,
    deleteUser,
} from './users'
