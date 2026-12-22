import { NextResponse } from 'next/server'
import { verifyApiToken } from '@/lib/auth'
import { getCurrencySettings, setActiveCurrency } from '@/lib/db/currencies'
import { ensureTablesExist } from '@/lib/db/client'

export async function PATCH(request: Request) {
    const authError = verifyApiToken(request)
    if (authError) {
        return authError
    }

    try {
        const data: unknown = await request.json()
        const body =
            data && typeof data === 'object' && !Array.isArray(data)
                ? (data as Record<string, unknown>)
                : {}
        const code =
            typeof body.currencyCode === 'string'
                ? body.currencyCode.trim().toUpperCase()
                : ''

        if (!/^[A-Z][A-Z0-9]{2,9}$/.test(code)) {
            return NextResponse.json(
                { error: 'Invalid currency code' },
                { status: 400 }
            )
        }

        await ensureTablesExist()
        if (!(await setActiveCurrency(code))) {
            return NextResponse.json(
                { error: 'Currency not found' },
                { status: 404 }
            )
        }

        return NextResponse.json(await getCurrencySettings())
    } catch (error) {
        console.error('Failed to update active currency:', error)
        return NextResponse.json(
            { error: 'Failed to update active currency' },
            { status: 500 }
        )
    }
}
