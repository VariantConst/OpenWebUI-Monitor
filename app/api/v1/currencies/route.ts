import { NextResponse } from 'next/server'
import { verifyApiToken } from '@/lib/auth'
import {
    createCurrency,
    getCurrencySettings,
    type Currency,
} from '@/lib/db/currencies'
import { ensureTablesExist } from '@/lib/db/client'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
    const authError = verifyApiToken(request)
    if (authError) {
        return authError
    }

    try {
        await ensureTablesExist()
        return NextResponse.json(await getCurrencySettings())
    } catch (error) {
        console.error('Failed to get currency settings:', error)
        return NextResponse.json(
            { error: 'Failed to get currency settings' },
            { status: 500 }
        )
    }
}

export async function POST(request: Request) {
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
        const code =
            typeof body.code === 'string' ? body.code.trim().toUpperCase() : ''
        const name = typeof body.name === 'string' ? body.name.trim() : ''
        const symbol = typeof body.symbol === 'string' ? body.symbol.trim() : ''
        const usdRate = body.usd_rate

        if (
            !/^[A-Z][A-Z0-9]{2,9}$/.test(code) ||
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
        const currency = await createCurrency({
            code,
            name,
            symbol,
            usd_rate: usdRate,
        } satisfies Currency)

        if (!currency) {
            return NextResponse.json(
                { error: 'Currency code already exists' },
                { status: 409 }
            )
        }

        return NextResponse.json(currency, { status: 201 })
    } catch (error) {
        console.error('Failed to create currency:', error)
        return NextResponse.json(
            { error: 'Failed to create currency' },
            { status: 500 }
        )
    }
}
