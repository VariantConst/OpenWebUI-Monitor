import { pool, query } from './client'

export interface Currency {
    code: string
    name: string
    symbol: string
    usd_rate: number
}

interface CurrencySettingRow {
    code: string
    name: string
    symbol: string
    usd_rate: string | number
    active_currency_code: string
}

export async function getCurrencySettings() {
    const result = await query<CurrencySettingRow>(`
      SELECT currencies.code,
             currencies.name,
             currencies.symbol,
             currencies.usd_rate,
             settings.active_currency_code
      FROM currencies
      CROSS JOIN currency_settings AS settings
      WHERE settings.id = 1
      ORDER BY currencies.code
    `)

    if (result.rows.length === 0) {
        throw new Error('Currency settings are not initialized')
    }

    return {
        currencies: result.rows.map(({ code, name, symbol, usd_rate }) => ({
            code,
            name,
            symbol,
            usd_rate: Number(usd_rate),
        })),
        activeCurrency: result.rows[0].active_currency_code,
    }
}

export async function createCurrency(currency: Currency) {
    const result = await pool.query(
        `INSERT INTO currencies (code, name, symbol, usd_rate)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (code) DO NOTHING
         RETURNING code, name, symbol, usd_rate`,
        [currency.code, currency.name, currency.symbol, currency.usd_rate]
    )

    return result.rows[0]
        ? { ...result.rows[0], usd_rate: Number(result.rows[0].usd_rate) }
        : null
}

export async function updateCurrency(
    code: string,
    currency: Omit<Currency, 'code'>
) {
    const result = await pool.query(
        `UPDATE currencies
         SET name = $2, symbol = $3, usd_rate = $4
         WHERE code = $1
         RETURNING code, name, symbol, usd_rate`,
        [code, currency.name, currency.symbol, currency.usd_rate]
    )

    return result.rows[0]
        ? { ...result.rows[0], usd_rate: Number(result.rows[0].usd_rate) }
        : null
}

export async function setActiveCurrency(code: string) {
    const client = await pool.connect()
    let transactionStarted = false

    try {
        await client.query('BEGIN')
        transactionStarted = true

        const current = await client.query(
            `SELECT settings.active_currency_code,
                    current_currency.usd_rate AS current_rate,
                    new_currency.usd_rate AS new_rate
             FROM currency_settings AS settings
             JOIN currencies AS current_currency
               ON current_currency.code = settings.active_currency_code
             JOIN currencies AS new_currency ON new_currency.code = $1
             WHERE settings.id = 1
             FOR UPDATE OF settings, current_currency, new_currency`,
            [code]
        )

        if (current.rows.length === 0) {
            await client.query('ROLLBACK')
            transactionStarted = false
            return false
        }

        const { active_currency_code, current_rate, new_rate } = current.rows[0]
        if (active_currency_code !== code) {
            await client.query(
                `UPDATE users
                 SET balance = ROUND(balance * ($1::NUMERIC / $2::NUMERIC), 6)`,
                [new_rate, current_rate]
            )
            await client.query(
                `UPDATE model_prices
                 SET input_price = ROUND(input_price * ($1::NUMERIC / $2::NUMERIC), 6),
                     output_price = ROUND(output_price * ($1::NUMERIC / $2::NUMERIC), 6),
                     per_msg_price = CASE
                         WHEN per_msg_price >= 0
                         THEN ROUND(per_msg_price * ($1::NUMERIC / $2::NUMERIC), 6)
                         ELSE per_msg_price
                     END`,
                [new_rate, current_rate]
            )
            await client.query(
                `UPDATE user_usage_records
                 SET cost = ROUND(cost * ($1::NUMERIC / $2::NUMERIC), 6),
                     balance_after = ROUND(balance_after * ($1::NUMERIC / $2::NUMERIC), 6)`,
                [new_rate, current_rate]
            )
            await client.query(
                `UPDATE currency_settings
                 SET active_currency_code = $1
                 WHERE id = 1`,
                [code]
            )
        }

        await client.query('COMMIT')
        transactionStarted = false
        return true
    } catch (error) {
        if (transactionStarted) {
            try {
                await client.query('ROLLBACK')
            } catch (rollbackError) {
                console.error(
                    'Currency conversion rollback failed:',
                    rollbackError
                )
            }
        }
        throw error
    } finally {
        client.release()
    }
}
