import { NextResponse } from 'next/server'
import { verifyApiToken } from '@/lib/auth'
import { updateCurrency } from '@/lib/db/currencies'
import { ensureTablesExist } from '@/lib/db/client'

export async function PUT(
    request: Request,
    { params }: { params: { code: string } }
) {
    const authError = verifyApiToken(request)
    if (authError) {
        return authError
    }

    try {
        const data: unknown = await request.json()
        if (!data || typeof data !== 'object' || Array.isArray(data)) {
            return NextResponse.json(
                { error: 'Invalid currency data' },
                { status: 400 }
            )
        }

        const body = data as Record<string, unknown>
        const name = typeof body.name === 'string' ? body.name.trim() : ''
        const symbol = typeof body.symbol === 'string' ? body.symbol.trim() : ''
        const usdRate = body.usd_rate
        const code = params.code.trim().toUpperCase()

        if (
            !name ||
            name.length > 100 ||
            !symbol ||
            symbol.length > 10 ||
            typeof usdRate !== 'number' ||
            !Number.isFinite(usdRate) ||
            usdRate <= 0 ||
            usdRate >= 10_000_000_000 ||
            Number(usdRate.toFixed(8)) !== usdRate ||
            (code === 'USD' && usdRate !== 1)
        ) {
            return NextResponse.json(
                { error: 'Invalid currency data' },
                { status: 400 }
            )
        }

        await ensureTablesExist()
        const currency = await updateCurrency(code, {
            name,
            symbol,
            usd_rate: usdRate,
        })

        if (!currency) {
            return NextResponse.json(
                { error: 'Currency not found' },
                { status: 404 }
            )
        }

        return NextResponse.json(currency)
    } catch (error) {
        console.error('Failed to update currency:', error)
        return NextResponse.json(
            { error: 'Failed to update currency' },
            { status: 500 }
        )
    }
}
