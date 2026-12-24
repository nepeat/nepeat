/* SPDX-License-Identifier: BSD-3-Clause */
/*
 * MelonShimDriver: BlueField-2 RShim console over PCIDriverKit.
 *
 * Start does read-only work only: open the function, check BAR0, turn on
 * memory decode if macOS left it off, take one read-only snapshot. No RShim
 * register is written until a client claims the card. See ../../PLAN.md.
 */
#include <os/log.h>
#include <string.h>
#include <time.h>

#include <DriverKit/IOLib.h>
#include <DriverKit/IOService.h>
#include <DriverKit/IODispatchQueue.h>
#include <DriverKit/IOTimerDispatchSource.h>
#include <DriverKit/OSAction.h>
#include <PCIDriverKit/IOPCIDevice.h>

#include "melonshim.h"
#include "ms_ucio.h"

#define MS_LOG(fmt, ...) os_log(OS_LOG_DEFAULT, "melonshim: " fmt, ##__VA_ARGS__)

#define MS_PCI_CMD_MEMORY 0x0002u

class MelonShimUserClient;

struct MelonShimDriver_IVars {
    IOPCIDevice *          pci;
    uint8_t                barIndex;
    uint8_t                barType;
    uint64_t               barSize;
    uint16_t               vendorId, deviceId, subsystemId;
    uint8_t                revisionId;
    uint16_t               cmdAtStart;
    uint64_t               generation;
    IOLock *               lock;
    ms_dev_t *             dev;
    MelonShimUserClient *  owner;     /* not retained; cleared by ClientGone */
    MelonShimUserClient *  netClient; /* same rules as owner */
    MelonShimUserClient *  clients[8];
    IODispatchQueue *      queue;
    IOTimerDispatchSource *timer;
    OSAction *             timerAction;
    IODispatchQueue *      pumpQueue; /* transmits while the net client gathers more */
    bool                   pumping;   /* under lock */
    uint32_t               waiting;   /* atomic: net calls that want the lock */
    bool                   stopping;
    uint64_t               ticks;
};

#include "MelonShimDriver.h"
#include "MelonShimUserClient.h"

static uint64_t sGeneration;

static uint64_t nowMs(void)
{
    return clock_gettime_nsec_np(CLOCK_UPTIME_RAW) / 1000000ull;
}

/* ---- BAR0 access for the core --------------------------------------- */

struct MsHwCtx { IOPCIDevice *pci; uint8_t index; uint64_t size; };

static int msRd64(void *ctx, uint32_t off, uint64_t *val)
{
    MsHwCtx *h = (MsHwCtx *)ctx;
    if ((off & 7) || (uint64_t)off + 8 > h->size) return -1;
    /* One 8-byte access. PCIDriverKit writes -1 on error, which the core
     * already treats as a card in reset. */
    h->pci->MemoryRead64(h->index, off, val);
    return 0;
}

static int msWr64(void *ctx, uint32_t off, uint64_t val)
{
    MsHwCtx *h = (MsHwCtx *)ctx;
    if ((off & 7) || (uint64_t)off + 8 > h->size) return -1;
    /* MemoryWrite64 reports nothing; an error here cannot be seen. */
    h->pci->MemoryWrite64(h->index, off, val);
    return 0;
}

static MsHwCtx sHwCtx; /* one function per process: IOUserServerOneProcess is not set */

static void drainQueue(void *) {}

/* ---- lifecycle ------------------------------------------------------- */

bool MelonShimDriver::init()
{
    if (!super::init()) return false;
    ivars = IONewZero(MelonShimDriver_IVars, 1);
    if (!ivars) return false;
    ivars->lock = IOLockAlloc();
    return ivars->lock != NULL;
}

void MelonShimDriver::free()
{
    if (ivars) {
        if (ivars->dev) IOFree(ivars->dev, sizeof(ms_dev_t));
        if (ivars->lock) IOLockFree(ivars->lock);
        IODelete(ivars, MelonShimDriver_IVars, 1);
    }
    super::free();
}

kern_return_t
IMPL(MelonShimDriver, Start)
{
    kern_return_t kr = Start(provider, SUPERDISPATCH);
    if (kr != kIOReturnSuccess) return kr;

    ivars->pci = OSDynamicCast(IOPCIDevice, provider);
    if (!ivars->pci) { (void)Stop(provider, SUPERDISPATCH); return kIOReturnNoDevice; }

    kr = ivars->pci->Open(this, 0);
    if (kr != kIOReturnSuccess) {
        MS_LOG("PCI Open failed: 0x%x", kr);
        ivars->pci = NULL;
        (void)Stop(provider, SUPERDISPATCH);
        return kr;
    }

    uint32_t id = 0, sub = 0, rev = 0;
    ivars->pci->ConfigurationRead32(0x00, &id);
    ivars->pci->ConfigurationRead32(0x2c, &sub);
    ivars->pci->ConfigurationRead32(0x08, &rev);
    ivars->vendorId = (uint16_t)id;
    ivars->deviceId = (uint16_t)(id >> 16);
    ivars->subsystemId = (uint16_t)(sub >> 16);
    ivars->revisionId = (uint8_t)rev;

    kr = ivars->pci->GetBARInfo(0, &ivars->barIndex, &ivars->barSize, &ivars->barType);
    if (kr != kIOReturnSuccess || ivars->vendorId != MS_PCI_VENDOR_MELLANOX ||
        ivars->deviceId != MS_PCI_DEVICE_BF2_RSHIM || ivars->barSize < MS_BF2_BAR0_SIZE) {
        MS_LOG("refusing %04x:%04x BAR0 kr=0x%x size=0x%llx", ivars->vendorId,
               ivars->deviceId, kr, (unsigned long long)ivars->barSize);
        ivars->pci->Close(this, 0);
        ivars->pci = NULL;
        (void)Stop(provider, SUPERDISPATCH);
        return kIOReturnNoDevice;
    }

    /* Memory decode only. The RShim needs no bus mastering: no DMA, no MSI. */
    ivars->pci->ConfigurationRead16(0x04, &ivars->cmdAtStart);
    if (!(ivars->cmdAtStart & MS_PCI_CMD_MEMORY)) {
        ivars->pci->ConfigurationWrite16(0x04, ivars->cmdAtStart | MS_PCI_CMD_MEMORY);
        MS_LOG("PCI command 0x%04x: memory decode enabled", ivars->cmdAtStart);
    }

    ivars->dev = (ms_dev_t *)IOMallocZero(sizeof(ms_dev_t));
    if (!ivars->dev) {
        ivars->pci->Close(this, 0);
        ivars->pci = NULL;
        (void)Stop(provider, SUPERDISPATCH);
        return kIOReturnNoMemory;
    }
    sHwCtx = (MsHwCtx){ ivars->pci, ivars->barIndex, ivars->barSize };
    ms_hw_t hw = { &sHwCtx, msRd64, msWr64 };
    ms_init(ivars->dev, &hw);
    ivars->generation = ++sGeneration ^ (nowMs() << 16);

    ms_probe_t p;
    ms_status_t ps = ms_probe(ivars->dev, &p);
    MS_LOG("attached %04x:%04x sub %04x rev %u BAR0 idx %u size 0x%llx type %u; probe %{public}s "
           "fabric_dim 0x%llx sp1 0x%llx boot_mode %llu locked %d keepalive %d",
           ivars->vendorId, ivars->deviceId, ivars->subsystemId, ivars->revisionId,
           ivars->barIndex, (unsigned long long)ivars->barSize, ivars->barType,
           ms_status_str(ps), (unsigned long long)p.fabric_dim,
           (unsigned long long)p.scratchpad1, (unsigned long long)(p.boot_control & 3),
           p.locked, p.keepalive_seen);

    if (IODispatchQueue::Create("pump", 0, 0, &ivars->pumpQueue) != kIOReturnSuccess)
        ivars->pumpQueue = NULL; /* works without, only slower */
    kr = StartTimer();
    if (kr != kIOReturnSuccess) {
        MS_LOG("timer start failed: 0x%x", kr);
        ms_detach(ivars->dev);
        ivars->pci->Close(this, 0);
        ivars->pci = NULL;
        (void)Stop(provider, SUPERDISPATCH);
        return kr;
    }
    return RegisterService();
}

kern_return_t
IMPL(MelonShimDriver, Stop)
{
    MS_LOG("stop");
    IOLockLock(ivars->lock);
    ivars->stopping = true;
    IOLockUnlock(ivars->lock);
    StopTimer();
    /* No pump starts once stopping is set; wait for the one that may be running. */
    if (ivars->pumpQueue) {
        ivars->pumpQueue->DispatchSync_f(NULL, drainQueue);
        ivars->pumpQueue->release();
        ivars->pumpQueue = NULL;
    }

    IOLockLock(ivars->lock);
    if (ivars->dev) {
        /* Give scratchpad1 back only if the BAR still decodes. */
        uint16_t cmd = 0;
        if (ivars->pci) ivars->pci->ConfigurationRead16(0x04, &cmd);
        if ((cmd & MS_PCI_CMD_MEMORY) && cmd != 0xffff)
            ms_release(ivars->dev, nowMs());
        ms_detach(ivars->dev);
    }
    MelonShimUserClient *clients[8];
    memcpy(clients, ivars->clients, sizeof(clients));
    memset(ivars->clients, 0, sizeof(ivars->clients));
    ivars->owner = NULL;
    ivars->netClient = NULL;
    IOLockUnlock(ivars->lock);
    for (unsigned i = 0; i < 8; i++)
        if (clients[i]) { clients[i]->Detach(); clients[i]->release(); }

    if (ivars->pci) ivars->pci->Close(this, 0);
    ivars->pci = NULL;
    return Stop(provider, SUPERDISPATCH);
}

kern_return_t
MelonShimDriver::NewUserClient_Impl(uint32_t type, IOUserClient ** userClient)
{
    if (!userClient) return kIOReturnBadArgument;
    *userClient = NULL;
    if (type != 0) return kIOReturnUnsupported;
    IOService *client = NULL;
    kern_return_t kr = Create(this, "MelonShimUserClientProperties", &client);
    if (kr != kIOReturnSuccess || !client) return kr ? kr : kIOReturnError;
    MelonShimUserClient *uc = OSDynamicCast(MelonShimUserClient, client);
    if (!uc) { client->release(); return kIOReturnError; }
    IOLockLock(ivars->lock);
    bool placed = false;
    for (unsigned i = 0; i < 8 && !ivars->stopping; i++)
        if (!ivars->clients[i]) { ivars->clients[i] = uc; uc->retain(); placed = true; break; }
    IOLockUnlock(ivars->lock);
    if (!placed) { client->release(); return kIOReturnNoResources; }
    *userClient = uc;
    return kIOReturnSuccess;
}

/* ---- timer ----------------------------------------------------------- */

static void armOnQueue(void *ctx)
{
    IOTimerDispatchSource *t = (IOTimerDispatchSource *)ctx;
    (void)t->WakeAtTime(kIOTimerClockUptimeRaw,
                        clock_gettime_nsec_np(CLOCK_UPTIME_RAW) + 10000000ull, 1000000ull);
}

kern_return_t MelonShimDriver::StartTimer()
{
    IODispatchQueue *queue = NULL;
    OSAction *action = NULL;
    kern_return_t kr = CopyDispatchQueue("Default", &queue);
    if (kr != kIOReturnSuccess || !queue) return kr ? kr : kIOReturnNotReady;
    ivars->queue = queue;
    kr = IOTimerDispatchSource::Create(queue, &ivars->timer);
    if (kr == kIOReturnSuccess) kr = CreateActionTimerFired(0, &action);
    if (kr == kIOReturnSuccess) kr = ivars->timer->SetHandler(action);
    if (kr == kIOReturnSuccess) { ivars->timerAction = action; action = NULL; }
    if (action) action->release();
    if (kr == kIOReturnSuccess) kr = ivars->timer->SetEnableWithCompletion(true, nullptr);
    if (kr == kIOReturnSuccess) {
        if (queue->OnQueue()) armOnQueue(ivars->timer);
        else queue->DispatchSync_f(ivars->timer, armOnQueue);
    }
    if (kr != kIOReturnSuccess) StopTimer();
    return kr;
}

void MelonShimDriver::StopTimer()
{
    IOTimerDispatchSource *timer = ivars->timer;
    IODispatchQueue *queue = ivars->queue;
    OSAction *action = ivars->timerAction;
    ivars->timer = NULL;
    ivars->queue = NULL;
    ivars->timerAction = NULL;
    if (timer) {
        /* Cancel completes after any running callback returns. Keep every
         * reference until then (MelonDMA 0.159 crash). */
        if (queue && !queue->OnQueue()) queue->DispatchSync_f(NULL, drainQueue);
        kern_return_t kr = timer->Cancel(^{
            if (action) action->release();
            if (queue) queue->release();
            timer->release();
        });
        if (kr != kIOReturnSuccess) MS_LOG("timer cancel failed 0x%x; references kept", kr);
        return;
    }
    if (action) action->release();
    if (queue) queue->release();
}

void
MelonShimDriver::TimerFired_Impl(OSAction * action, uint64_t time)
{
    (void)action; (void)time;
    IOLockLock(ivars->lock);
    IOTimerDispatchSource *timer = ivars->stopping ? NULL : ivars->timer;
    bool active = false;
    if (timer && ivars->dev) {
        ms_tick(ivars->dev, nowMs());
        ivars->ticks++;
        active = ivars->dev->state != MS_ST_IDLE;
    }
    IOLockUnlock(ivars->lock);
    if (timer)
        (void)timer->WakeAtTime(kIOTimerClockUptimeRaw,
                                clock_gettime_nsec_np(CLOCK_UPTIME_RAW) +
                                (active ? 10000000ull : 250000000ull), 1000000ull);
}

/* ---- client operations ----------------------------------------------- */

uint64_t MelonShimDriver::Generation() { return ivars->generation; }

static bool ownerOk(MelonShimDriver_IVars *iv, MelonShimUserClient *c)
{
    return iv->owner == c && iv->dev && iv->dev->state != MS_ST_IDLE;
}

void MelonShimDriver::GetInfo(MelonShimUserClient * c, struct ms_uc_info * o)
{
    memset(o, 0, sizeof(*o));
    o->abi = MS_UC_ABI;
    IOLockLock(ivars->lock);
    o->generation = ivars->generation;
    o->vendor_id = ivars->vendorId;
    o->device_id = ivars->deviceId;
    o->subsystem_id = ivars->subsystemId;
    o->revision_id = ivars->revisionId;
    o->bar_size = ivars->barSize;
    o->bar_type = ivars->barType;
    o->bar_memory_index = ivars->barIndex;
    o->pci_command_at_start = ivars->cmdAtStart;
    o->owner = !ivars->owner ? MS_OWNER_NONE : ivars->owner == c ? MS_OWNER_YOU : MS_OWNER_OTHER_CLIENT;
    o->ticks = ivars->ticks;
    ms_dev_t *d = ivars->dev;
    if (d) {
        ms_probe_t p;
        o->status = ms_probe(d, &p);
        o->fabric_dim = p.fabric_dim; o->scratchpad1 = p.scratchpad1;
        o->boot_control = p.boot_control; o->reset_control = p.reset_control;
        o->uptime = p.uptime; o->uptime_por = p.uptime_por;
        o->tth_sts = p.tth_sts; o->htt_sts = p.htt_sts;
        o->readable = p.readable; o->locked = p.locked;
        o->keepalive_seen = p.keepalive_seen; o->reset_disabled = p.reset_disabled;
        o->state = d->state; o->last_result = d->last_result; o->boot_phase = d->boot;
        o->reset_flags = (d->reset_done ? 1u : 0) | (d->reset_observed ? 2u : 0) |
                         (d->reset_uncertain ? 4u : 0);
        const ms_stats_t *s = &d->stats;
        o->rx_words = s->rx_words; o->rx_overrun_bytes = s->rx_overrun_bytes;
        o->rx_backpressure = s->rx_backpressure; o->rx_io_err = s->rx_io_err;
        o->tx_words = s->tx_words; o->tx_bytes = s->tx_bytes; o->tx_stalls = s->tx_stalls;
        o->tx_io_err = s->tx_io_err; o->keepalives = s->keepalives;
        o->keepalive_skipped_dbg = s->keepalive_skipped_dbg; o->bad_reads = s->bad_reads;
        o->sync_words = s->sync_words;
        const ms_rx_t *r = &d->rx;
        o->cons_frames = r->cons_frames; o->cons_bytes = r->cons_bytes;
        o->net_frames = r->net_frames; o->net_oversize = r->net_oversize;
        o->ctrl_frames = r->ctrl_frames; o->ctrl_bad_cksum = r->ctrl_bad_cksum;
        o->zero_words = r->zero_words; o->desyncs = r->desyncs; o->dropped_words = r->dropped_words;
        o->boot_bytes = d->boot_bytes;
        o->net_rx_frames = s->net_rx_frames; o->net_rx_bytes = s->net_rx_bytes;
        o->net_rx_drops = s->net_rx_drops;
        o->net_tx_frames = s->net_tx_frames; o->net_tx_bytes = s->net_tx_bytes;
        o->net_client = !ivars->netClient ? MS_OWNER_NONE :
                        ivars->netClient == c ? MS_OWNER_YOU : MS_OWNER_OTHER_CLIENT;
    } else {
        o->status = MS_E_DETACHED;
    }
    IOLockUnlock(ivars->lock);
}

/* The console's owner and the net client share one claim, and whoever comes
 * second may find it still in arbitration. */
static uint32_t claimLocked(ms_dev_t *d)
{
    if (d->state == MS_ST_CLAIM_READY || d->state == MS_ST_CLAIM_ARB) return MS_E_PENDING;
    return ms_claim(d, nowMs());
}

uint32_t MelonShimDriver::Claim(MelonShimUserClient * c)
{
    uint32_t s;
    IOLockLock(ivars->lock);
    if (!ivars->dev || ivars->stopping) s = MS_E_DETACHED;
    else if (ivars->owner && ivars->owner != c && ivars->dev->state != MS_ST_IDLE) s = MS_E_DENIED;
    else {
        s = claimLocked(ivars->dev);
        if (s == MS_E_PENDING || s == MS_OK) {
            ivars->owner = c;
            ms_cons_open(ivars->dev, true);
        }
    }
    IOLockUnlock(ivars->lock);
    return s;
}

/* A boot stream left open by a departing owner: drop the tail, select eMMC.
 * The card then needs a reset to boot from eMMC again. Lock held. */
static void abortBootLocked(ms_dev_t *d)
{
    if (d && d->boot != MS_BOOT_NONE) {
        ms_boot_result_t r;
        ms_status_t s = ms_boot_abort(d, &r);
        os_log(OS_LOG_DEFAULT, "melonshim: boot stream aborted on release: %{public}s, %llu bytes, mode %llu",
               ms_status_str(s), (unsigned long long)r.bytes_confirmed, (unsigned long long)r.observed_mode);
    }
}

/* The console's owner leaves. The card stays claimed for a net client; the
 * console output is then drained and dropped, so UEFI cannot block on it. */
static void ownerLeavesLocked(MelonShimDriver_IVars *iv)
{
    iv->owner = NULL;
    if (!iv->dev || iv->stopping) return;
    abortBootLocked(iv->dev);
    if (iv->netClient) ms_cons_open(iv->dev, false);
    else ms_release(iv->dev, nowMs());
}

static void netLeavesLocked(MelonShimDriver_IVars *iv)
{
    iv->netClient = NULL;
    if (!iv->dev || iv->stopping) return;
    ms_net_open(iv->dev, false);
    if (!iv->owner) ms_release(iv->dev, nowMs());
}

uint32_t MelonShimDriver::Release(MelonShimUserClient * c)
{
    uint32_t s = MS_E_NOT_OWNER;
    IOLockLock(ivars->lock);
    if (ivars->owner == c && ivars->dev) {
        ownerLeavesLocked(ivars);
        s = MS_OK;
    }
    IOLockUnlock(ivars->lock);
    return s;
}

uint32_t MelonShimDriver::ConsoleRead(MelonShimUserClient * c, uint32_t max,
                                      struct ms_uc_cons_read_resp * o)
{
    IOLockLock(ivars->lock);
    if (!ownerOk(ivars, c)) {
        uint32_t s = ivars->dev && ivars->owner == c ? ivars->dev->last_result : MS_E_NOT_OWNER;
        IOLockUnlock(ivars->lock);
        return s ? s : MS_E_NOT_OWNER;
    }
    if (max > MS_UC_CONS_MAX) max = MS_UC_CONS_MAX;
    o->len = (uint32_t)ms_cons_read(ivars->dev, o->data, max);
    IOLockUnlock(ivars->lock);
    return MS_OK;
}

uint32_t MelonShimDriver::ConsoleWrite(MelonShimUserClient * c, const uint8_t * data,
                                       uint32_t len, uint32_t * accepted)
{
    size_t acc = 0;
    uint32_t s;
    IOLockLock(ivars->lock);
    if (!ownerOk(ivars, c)) s = MS_E_NOT_OWNER;
    else s = ms_cons_write(ivars->dev, data, len, &acc);
    IOLockUnlock(ivars->lock);
    *accepted = (uint32_t)acc;
    return s;
}

uint32_t MelonShimDriver::Reset(MelonShimUserClient * c)
{
    uint32_t s;
    IOLockLock(ivars->lock);
    if (!ivars->dev || ivars->stopping) s = MS_E_DETACHED;
    else if (ivars->owner != c || ivars->dev->state != MS_ST_OWNED) s = MS_E_NOT_OWNER;
    else {
        s = ms_reset(ivars->dev, nowMs());
        os_log(OS_LOG_DEFAULT, "melonshim: chip reset requested: %{public}s", ms_status_str((ms_status_t)s));
    }
    IOLockUnlock(ivars->lock);
    return s;
}

uint32_t MelonShimDriver::LogRead(MelonShimUserClient * c, bool clear, struct ms_uc_log_resp * o)
{
    uint32_t s, n = 0;
    IOLockLock(ivars->lock);
    if (!ivars->dev || ivars->stopping) s = MS_E_DETACHED;
    else if (ivars->owner != c) s = MS_E_NOT_OWNER;
    else s = ms_log_read(ivars->dev, clear, o->words, 128, &n);
    IOLockUnlock(ivars->lock);
    o->n = n;
    return s;
}

struct BenchLane { ms_hw_t hw; uint32_t count; uint64_t bad; };

static void benchLane(void *ctx)
{
    BenchLane *l = (BenchLane *)ctx;
    for (uint32_t i = 0; i < l->count; i++) {
        uint64_t v;
        l->hw.rd64(l->hw.ctx, MS_R_FABRIC_DIM, &v);
        if (MS_BAD_CTRL_REG(v)) l->bad++;
    }
}

uint32_t MelonShimDriver::Bench(uint32_t count, uint32_t threads, struct ms_uc_bench_resp * o)
{
    if (count > 200000) count = 200000;
    if (threads > 8) threads = 8;
    uint32_t s = MS_OK;
    uint64_t bad = 0, ns = 0;
    IOLockLock(ivars->lock);
    ms_dev_t *d = ivars->dev;
    if (!d || ivars->stopping || !d->hw.rd64) s = MS_E_DETACHED;
    else if (d->state == MS_ST_RESET_WAIT || d->boot == MS_BOOT_WAIT) s = MS_E_NOT_READY;
    else {
        BenchLane lane[8] = {};
        IODispatchQueue *q[8] = {};
        if (threads < 1) threads = 1;
        for (uint32_t i = 0; i < threads; i++) {
            lane[i].hw = d->hw;
            lane[i].count = count / threads;
            if (i && IODispatchQueue::Create("bench", 0, 0, &q[i]) != kIOReturnSuccess) lane[i].count = 0;
        }
        uint64_t t0 = clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
        for (uint32_t i = 1; i < threads; i++) if (q[i]) q[i]->DispatchAsync_f(&lane[i], benchLane);
        benchLane(&lane[0]);
        for (uint32_t i = 1; i < threads; i++) if (q[i]) q[i]->DispatchSync_f(NULL, drainQueue);
        ns = clock_gettime_nsec_np(CLOCK_UPTIME_RAW) - t0;
        count = 0;
        for (uint32_t i = 0; i < threads; i++) {
            count += lane[i].count;
            bad += lane[i].bad;
            if (q[i]) q[i]->release();
        }
    }
    IOLockUnlock(ivars->lock);
    o->count = count; o->ns = ns; o->bad = bad;
    return s;
}

uint32_t MelonShimDriver::BootBegin(MelonShimUserClient * c)
{
    uint32_t s;
    IOLockLock(ivars->lock);
    if (!ivars->dev || ivars->stopping) s = MS_E_DETACHED;
    else if (ivars->owner != c) s = MS_E_NOT_OWNER;
    else s = ms_boot_begin(ivars->dev, nowMs());
    IOLockUnlock(ivars->lock);
    os_log(OS_LOG_DEFAULT, "melonshim: boot stream begin: %{public}s", ms_status_str((ms_status_t)s));
    return s;
}

/* Push as much of data as the boot FIFO takes within ~2 s. The driver lock
 * is taken per ms_boot_write() call (at most MS_BOOT_BUDGET words), so the
 * timer keeps the keepalive and console RX going between bursts. */
uint32_t MelonShimDriver::BootWrite(MelonShimUserClient * c, const uint8_t * data, uint32_t len,
                                    uint32_t * accepted, uint64_t * bootBytes)
{
    uint64_t deadline = nowMs() + 2000;
    size_t off = 0;
    uint32_t s = MS_OK;
    while (off < len) {
        size_t acc = 0;
        IOLockLock(ivars->lock);
        if (!ivars->dev || ivars->stopping) s = MS_E_DETACHED;
        else if (ivars->owner != c) s = MS_E_NOT_OWNER;
        else s = ms_boot_write(ivars->dev, nowMs(), data + off, len - off, &acc);
        if (ivars->dev) *bootBytes = ivars->dev->boot_bytes;
        IOLockUnlock(ivars->lock);
        off += acc;
        if (s == MS_OK) continue;
        if (s == MS_E_WOULD_BLOCK && nowMs() < deadline) continue;
        break;
    }
    *accepted = (uint32_t)off;
    if (off == len) return MS_OK;
    return s == MS_OK ? MS_E_WOULD_BLOCK : s;
}

uint32_t MelonShimDriver::BootEnd(MelonShimUserClient * c, bool abort, struct ms_uc_boot_result_resp * o)
{
    ms_boot_result_t r = {};
    uint32_t s;
    IOLockLock(ivars->lock);
    if (!ivars->dev || ivars->stopping) s = MS_E_DETACHED;
    else if (ivars->owner != c) s = MS_E_NOT_OWNER;
    else s = abort ? ms_boot_abort(ivars->dev, &r) : ms_boot_finish(ivars->dev, &r);
    IOLockUnlock(ivars->lock);
    o->observed_mode = (uint32_t)r.observed_mode;
    o->bytes_confirmed = r.bytes_confirmed;
    o->mode_write_ok = r.mode_write_ok; o->tail_write_ok = r.tail_write_ok;
    o->mode_verified = r.mode_verified; o->needs_reset = r.needs_reset;
    os_log(OS_LOG_DEFAULT, "melonshim: boot stream %{public}s: %{public}s, %llu bytes, mode %u",
           abort ? "abort" : "finish", ms_status_str((ms_status_t)s),
           (unsigned long long)r.bytes_confirmed, o->observed_mode);
    return s;
}

uint32_t MelonShimDriver::NetOpen(MelonShimUserClient * c)
{
    uint32_t s;
    IOLockLock(ivars->lock);
    if (!ivars->dev || ivars->stopping) s = MS_E_DETACHED;
    else if (ivars->netClient && ivars->netClient != c) s = MS_E_DENIED;
    else {
        /* Mid-reset the claim is already ours: just join it. */
        ms_state_t st = ivars->dev->state;
        s = st == MS_ST_RESET_WAIT || st == MS_ST_RESET_READY ? (uint32_t)MS_E_PENDING
                                                              : claimLocked(ivars->dev);
        if (s == MS_E_PENDING || s == MS_OK) {
            ivars->netClient = c;
            ms_net_open(ivars->dev, true);
        }
    }
    IOLockUnlock(ivars->lock);
    return s;
}

uint32_t MelonShimDriver::NetClose(MelonShimUserClient * c)
{
    uint32_t s = MS_E_NOT_OWNER;
    IOLockLock(ivars->lock);
    if (ivars->netClient == c) { netLeavesLocked(ivars); s = MS_OK; }
    IOLockUnlock(ivars->lock);
    return s;
}

/* Lock held. The net client's polling drives the pump: the 10 ms timer alone
 * would cap the 2 KiB FIFO at 200 KB/s. */
static uint32_t netReadyLocked(MelonShimDriver_IVars *iv, MelonShimUserClient *c, bool pump)
{
    if (!iv->dev || iv->stopping) return MS_E_DETACHED;
    if (iv->netClient != c) return MS_E_NOT_OWNER;
    if (pump) ms_tick(iv->dev, nowMs());
    if (iv->dev->state != MS_ST_IDLE) return MS_OK;
    return iv->dev->last_result ? iv->dev->last_result : (uint32_t)MS_E_NOT_OWNER;
}

/* The FIFO holds 2 KiB, about 60 us of traffic, so it has to be refilled while
 * the client is busy fetching the next packets. Runs until the queue is empty,
 * or until the Arm has taken nothing for 5 ms (the timer carries on then). */
static void pumpNet(void *ctx)
{
    MelonShimDriver_IVars *iv = (MelonShimDriver_IVars *)ctx;
    uint64_t moved = nowMs();
    uint32_t last = 0;
    for (;;) {
        /* IOLock is not fair: let a waiting client in. */
        for (int i = 0; i < 100 && __atomic_load_n(&iv->waiting, __ATOMIC_RELAXED); i++) IODelay(1);
        IOLockLock(iv->lock);
        bool run = !iv->stopping && iv->dev && iv->dev->state == MS_ST_OWNED;
        if (run) ms_tick(iv->dev, nowMs());
        uint32_t left = run ? ms_net_tx_queued(iv->dev) : 0;
        if (left != last) { last = left; moved = nowMs(); }
        if (!left || nowMs() - moved > 5) {
            iv->pumping = false;
            IOLockUnlock(iv->lock);
            return;
        }
        IOLockUnlock(iv->lock);
        /* Queue still long after a tick: the FIFO is full. Looking again at once
         * buys a few words for a 2.4 us register read; let the Arm drain some. */
        IODelay(10);
    }
}

static void lockNet(MelonShimDriver_IVars *iv)
{
    __atomic_fetch_add(&iv->waiting, 1, __ATOMIC_RELAXED);
    IOLockLock(iv->lock);
    __atomic_fetch_sub(&iv->waiting, 1, __ATOMIC_RELAXED);
}

uint32_t MelonShimDriver::NetRead(MelonShimUserClient * c, struct ms_uc_net_read_resp * o)
{
    uint32_t s, n = 0;
    lockNet(ivars);
    /* A tick can bring in more than one call carries out: only when needed. */
    s = netReadyLocked(ivars, c, ivars->dev && ms_net_rx_queued(ivars->dev) < MS_UC_NET_DATA);
    while (s == MS_OK && MS_UC_NET_DATA - n >= 2 + MS_NET_FRAME_MAX) {
        size_t k = ms_net_read(ivars->dev, o->data + n + 2, MS_NET_FRAME_MAX);
        if (!k) break;
        o->data[n] = (uint8_t)k;
        o->data[n + 1] = (uint8_t)(k >> 8);
        n += 2 + (uint32_t)k;
    }
    IOLockUnlock(ivars->lock);
    o->len = n;
    return s;
}

uint32_t MelonShimDriver::NetWrite(MelonShimUserClient * c, const uint8_t * data, uint32_t len,
                                   uint32_t * accepted)
{
    uint32_t s, off = 0;
    lockNet(ivars);
    s = netReadyLocked(ivars, c, false);
    while (s == MS_OK && off < len) {
        uint32_t k = len - off < 2 ? 0 : data[off] | (uint32_t)data[off + 1] << 8;
        if (!k || k > len - off - 2) { s = MS_E_INVAL; break; }
        s = ms_net_write(ivars->dev, data + off + 2, k);
        if (s == MS_OK) off += 2 + k;
    }
    if (off && ivars->pumpQueue && !ivars->pumping) {
        ivars->pumping = true;
        ivars->pumpQueue->DispatchAsync_f(ivars, pumpNet);
    }
    IOLockUnlock(ivars->lock);
    *accepted = off;
    return s;
}

uint32_t MelonShimDriver::Detach(MelonShimUserClient * c, bool force)
{
    IOLockLock(ivars->lock);
    if (!ivars->dev || ivars->stopping) { IOLockUnlock(ivars->lock); return MS_E_DETACHED; }
    bool other = ((ivars->owner && ivars->owner != c) ||
                  (ivars->netClient && ivars->netClient != c)) && ivars->dev->state != MS_ST_IDLE;
    if (other && (!force || ivars->dev->boot == MS_BOOT_OPEN)) {
        IOLockUnlock(ivars->lock);
        return MS_E_DENIED;
    }
    if (ivars->owner || ivars->netClient) {
        /* Ours, or (forced) another client's: release SP1 cleanly either way. */
        abortBootLocked(ivars->dev);
        ms_release(ivars->dev, nowMs());
        if (other) os_log(OS_LOG_DEFAULT, "melonshim: forced detach released another client's claim");
        ivars->owner = NULL;
        ivars->netClient = NULL;
    }
    IOLockUnlock(ivars->lock);
    kern_return_t kr = Terminate(0);
    os_log(OS_LOG_DEFAULT, "melonshim: detach requested, Terminate 0x%x", kr);
    return kr == kIOReturnSuccess ? MS_OK : MS_E_IO;
}

void MelonShimDriver::ClientGone(MelonShimUserClient * c)
{
    bool tracked = false;
    IOLockLock(ivars->lock);
    for (unsigned i = 0; i < 8; i++)
        if (ivars->clients[i] == c) { ivars->clients[i] = NULL; tracked = true; }
    /* The process died or closed without Release / NetClose. */
    if (ivars->netClient == c) netLeavesLocked(ivars);
    if (ivars->owner == c) ownerLeavesLocked(ivars);
    IOLockUnlock(ivars->lock);
    if (tracked) c->release();
}
