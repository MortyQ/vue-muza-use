/**
 * useApiBatch — polling driven by the shared usePolling
 *
 * Covers:
 *  - a dynamic `poll` change applies right away (0 → N starts, N → M re-times, → 0 cancels)
 *  - a tab hidden when a run finishes catches up once when it becomes visible again
 *  - a getter reading an object replaced on every answer does not restart polling
 */
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest'
import { defineComponent, ref, type Ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import type { AxiosInstance } from 'axios'
import { useApiBatch } from '../src/useApiBatch'
import { createApi } from '../src/plugin'
import type { UseApiBatchOptions } from '../src/types'

const mockAxios = {
    request: vi.fn(),
    interceptors: {
        request: { use: vi.fn() },
        response: { use: vi.fn() },
    },
    defaults: { headers: { common: {} } },
} as unknown as AxiosInstance

/** Safety cap: a regression must fail the assertion, not loop forever. */
const REQUEST_CAP = 20

const mountBatch = (options: UseApiBatchOptions) => {
    let batch!: ReturnType<typeof useApiBatch>
    const wrapper = mount(
        defineComponent({
            setup() {
                batch = useApiBatch(['/x'], options)
                return () => null
            },
        }),
        { global: { plugins: [createApi({ axios: mockAxios })] } },
    )
    return { wrapper, batch }
}

const requestCount = (): number => (mockAxios.request as unknown as Mock).mock.calls.length

const setHidden = (hidden: boolean) => {
    Object.defineProperty(document, 'hidden', { value: hidden, configurable: true })
}

describe('useApiBatch — dynamic poll', () => {
    beforeEach(() => {
        vi.useFakeTimers()
        vi.clearAllMocks()
        setHidden(false)
        ;(mockAxios.request as unknown as Mock).mockImplementation(async () => {
            if (requestCount() > REQUEST_CAP) throw new Error('request cap exceeded')
            return { data: { job: 1 }, status: 200 }
        })
    })

    afterEach(() => {
        setHidden(false)
        vi.useRealTimers()
    })

    it('starts polling when poll goes 0 → 5000 while idle', async () => {
        const poll = ref(0)
        const { wrapper } = mountBatch({ poll })
        await flushPromises()
        expect(requestCount()).toBe(0)

        poll.value = 5000
        await flushPromises()
        expect(requestCount()).toBe(1)

        await vi.advanceTimersByTimeAsync(5000)
        expect(requestCount()).toBe(2)
        await vi.advanceTimersByTimeAsync(5000)
        expect(requestCount()).toBe(3)

        wrapper.unmount()
    })

    it('applies a shorter interval right away (5000 → 1000)', async () => {
        const poll = ref(5000)
        const { wrapper, batch } = mountBatch({ poll })
        await batch.execute()
        expect(requestCount()).toBe(1)

        poll.value = 1000
        await flushPromises()
        const afterChange = requestCount()

        await vi.advanceTimersByTimeAsync(1000)
        expect(requestCount()).toBe(afterChange + 1)

        wrapper.unmount()
    })

    it('cancels the scheduled tick when poll goes to 0', async () => {
        const poll = ref(5000)
        const { wrapper, batch } = mountBatch({ poll })
        await batch.execute()
        expect(requestCount()).toBe(1)

        poll.value = 0
        await flushPromises()
        await vi.advanceTimersByTimeAsync(20000)

        expect(requestCount()).toBe(1)
        wrapper.unmount()
    })

    it('catches up once and resumes polling when a hidden tab becomes visible', async () => {
        setHidden(true)
        const { wrapper, batch } = mountBatch({ poll: 5000 })
        await batch.execute()
        expect(requestCount()).toBe(1)

        // Hidden at run end → nothing scheduled
        await vi.advanceTimersByTimeAsync(20000)
        expect(requestCount()).toBe(1)

        setHidden(false)
        document.dispatchEvent(new Event('visibilitychange'))
        await flushPromises()
        expect(requestCount()).toBe(2)

        await vi.advanceTimersByTimeAsync(5000)
        expect(requestCount()).toBe(3)

        wrapper.unmount()
    })

    it('does not run back-to-back when a getter reads an object replaced on every answer', async () => {
        const record: Ref<{ job: number } | null> = ref(null)
        const { wrapper } = mountBatch({
            immediate: true,
            poll: () => (record.value?.job ? 5000 : 0),
            onItemSuccess: () => {
                record.value = { job: 1 } // a new object on every answer
            },
        })

        await flushPromises()
        // The first answer flips the interval 0 → 5000: a real change, so it may restart once
        const afterFlip = requestCount()
        expect(afterFlip).toBeLessThanOrEqual(2)

        await flushPromises()
        expect(requestCount()).toBe(afterFlip)

        await vi.advanceTimersByTimeAsync(5000)
        expect(requestCount()).toBe(afterFlip + 1)
        expect(requestCount()).toBeLessThan(REQUEST_CAP)

        wrapper.unmount()
    })
})
