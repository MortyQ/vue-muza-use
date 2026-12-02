import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from "vitest";
import { defineComponent, nextTick, ref } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import type { AxiosInstance } from "axios";
import { useApi } from "../src/useApi";
import { createApi } from "../src/plugin";
import type { UseApiOptions } from "../src/types";

const mockAxios = {
    request: vi.fn(),
    interceptors: {
        request: { use: vi.fn() },
        response: { use: vi.fn() },
    },
    defaults: { headers: { common: {} } },
} as unknown as AxiosInstance;

/** Safety cap: a regression must fail the assertion, not loop forever. */
const REQUEST_CAP = 20;

const mountApi = (options: UseApiOptions) =>
    mount(
        defineComponent({
            setup() {
                useApi("/x", options);
                return () => null;
            },
        }),
        { global: { plugins: [createApi({ axios: mockAxios })] } },
    );

const requestCount = (): number => (mockAxios.request as unknown as Mock).mock.calls.length;

describe("useApi — poll restart only on a real config change", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.clearAllMocks();
        (mockAxios.request as unknown as Mock).mockImplementation(async () => {
            if (requestCount() > REQUEST_CAP) throw new Error("request cap exceeded");
            return { data: { job: 1 }, status: 200 };
        });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("does not restart when a getter reads an object replaced on every answer and the interval is unchanged", async () => {
        const record = ref<{ job: number } | null>(null);

        const wrapper = mountApi({
            immediate: true,
            poll: () => (record.value?.job ? 5000 : 0),
            onSuccess: (response) => {
                record.value = { job: 1 }; // a new object on every answer
            },
        });

        await flushPromises();
        // The first answer flips the interval 0 → 5000: a real change, so it restarts
        // once (initial request + one restart). Later answers replace the record but
        // leave the interval at 5000 and must not restart again.
        expect(requestCount()).toBe(2);

        await vi.advanceTimersByTimeAsync(4999);
        expect(requestCount()).toBe(2);

        await vi.advanceTimersByTimeAsync(1);
        await flushPromises();
        expect(requestCount()).toBe(3);

        wrapper.unmount();
    });

    it("restarts immediately when an interval ref in the poll object changes", async () => {
        const interval = ref(5000);
        const whenHidden = ref(false);

        const wrapper = mountApi({ immediate: true, poll: { interval, whenHidden } });
        await flushPromises();
        expect(requestCount()).toBe(1);

        interval.value = 1000;
        await nextTick();
        await flushPromises();
        expect(requestCount()).toBe(2);

        await vi.advanceTimersByTimeAsync(1000);
        await flushPromises();
        expect(requestCount()).toBe(3);

        wrapper.unmount();
    });

    it("stops polling when the interval changes to 0", async () => {
        const interval = ref(1000);

        const wrapper = mountApi({ immediate: true, poll: { interval } });
        await flushPromises();
        expect(requestCount()).toBe(1);

        interval.value = 0;
        await nextTick();
        await flushPromises();
        const afterStop = requestCount();

        await vi.advanceTimersByTimeAsync(10_000);
        expect(requestCount()).toBe(afterStop);

        wrapper.unmount();
    });

    it("applies a whenHidden change (hidden tab: polling resumes once whenHidden becomes true)", async () => {
        const hiddenSpy = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
        const whenHidden = ref(false);

        const wrapper = mountApi({ immediate: true, poll: { interval: 1000, whenHidden } });
        await flushPromises();
        expect(requestCount()).toBe(1);

        // Hidden + whenHidden=false: no tick is scheduled.
        await vi.advanceTimersByTimeAsync(5000);
        expect(requestCount()).toBe(1);

        whenHidden.value = true;
        await nextTick();
        await flushPromises();
        expect(requestCount()).toBe(2);

        await vi.advanceTimersByTimeAsync(1000);
        await flushPromises();
        expect(requestCount()).toBe(3);

        wrapper.unmount();
        hiddenSpy.mockRestore();
    });
});
