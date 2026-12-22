import { NextRequest, NextResponse } from 'next/server'
import { ensureTablesExist, withCurrencySnapshot } from '@/lib/db/client'
import { ensureUserTableExists } from '@/lib/db/users'
import { verifyApiToken } from '@/lib/auth'

export async function GET(req: NextRequest) {
    const authError = verifyApiToken(req)
    if (authError) {
        return authError
    }

    try {
        await ensureTablesExist()
        await ensureUserTableExists()

        const { searchParams } = new URL(req.url)
        const page = parseInt(searchParams.get('page') || '1')
        const pageSize = parseInt(searchParams.get('pageSize') || '20')
        const sortField = searchParams.get('sortField')
        const sortOrder = searchParams.get('sortOrder')
        const search = searchParams.get('search')
        const deleted = searchParams.get('deleted') === 'true'

        const conditions = [`deleted = ${deleted}`]
        const params: unknown[] = []
        let paramIndex = 1

        if (search) {
            conditions.push(
                `(LOWER(name) LIKE $${paramIndex} OR LOWER(email) LIKE $${paramIndex})`
            )
            params.push(`%${search.toLowerCase()}%`)
            paramIndex++
        }

        const whereClause = `WHERE ${conditions.join(' AND ')}`

        const { currencyCode, result: queryResults } =
            await withCurrencySnapshot(async (client) => {
                const countResult = await client.query(
                    `SELECT COUNT(*) FROM users ${whereClause}`,
                    params
                )
                const result = await client.query(
                    `SELECT id, email, name, role, balance, deleted, created_at 
       FROM users 
       ${whereClause} 
       ${
           sortField
               ? `ORDER BY ${sortField} ${sortOrder === 'descend' ? 'DESC' : 'ASC'}`
               : 'ORDER BY created_at DESC'
       }
       LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`,
                    [...params, pageSize, (page - 1) * pageSize]
                )
                return { countResult, result }
            })
        const { countResult, result } = queryResults
        const total = parseInt(countResult.rows[0].count)

        return NextResponse.json(
            {
                users: result.rows,
                total,
                page,
                pageSize,
                currencyCode,
            },
            { headers: { 'X-Currency-Code': currencyCode } }
        )
    } catch (error) {
        console.error('Failed to fetch users:', error)
        return NextResponse.json(
            { error: 'Failed to fetch users' },
            { status: 500 }
        )
    }
}
