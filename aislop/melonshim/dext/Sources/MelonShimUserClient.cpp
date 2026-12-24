/* SPDX-License-Identifier: BSD-3-Clause */
#include <string.h>

#include <DriverKit/IOLib.h>
#include <DriverKit/IOMemoryMap.h>
#include <DriverKit/IOMemoryDescriptor.h>
#include <DriverKit/IOUserClient.h>
#include <DriverKit/OSData.h>

#include "melonshim.h"
#include "ms_ucio.h"

class MelonShimDriver;

struct MelonShimUserClient_IVars {
    MelonShimDriver * core;
    IOLock *          lock;      /* serialises methods against Detach */
    bool              detached;
};

#include "MelonShimDriver.h"
#include "MelonShimUserClient.h"

bool MelonShimUserClient::init()
{
    if (!super::init()) return false;
    ivars = IONewZero(MelonShimUserClient_IVars, 1);
    if (!ivars) return false;
    ivars->lock = IOLockAlloc();
    return ivars->lock != NULL;
}

void MelonShimUserClient::free()
{
    if (ivars) {
        if (ivars->lock) IOLockFree(ivars->lock);
        IODelete(ivars, MelonShimUserClient_IVars, 1);
    }
    super::free();
}

kern_return_t
IMPL(MelonShimUserClient, Start)
{
    kern_return_t kr = Start(provider, SUPERDISPATCH);
    if (kr != kIOReturnSuccess) return kr;
    ivars->core = OSDynamicCast(MelonShimDriver, provider);
    if (!ivars->core) { (void)Stop(provider, SUPERDISPATCH); return kIOReturnNoDevice; }
    return kIOReturnSuccess;
}

kern_return_t
IMPL(MelonShimUserClient, Stop)
{
    MelonShimDriver *core = NULL;
    IOLockLock(ivars->lock);
    core = ivars->detached ? NULL : ivars->core;
    ivars->detached = true;
    ivars->core = NULL;
    IOLockUnlock(ivars->lock);
    if (core) core->ClientGone(this);
    return Stop(provider, SUPERDISPATCH);
}

void MelonShimUserClient::Detach()
{
    IOLockLock(ivars->lock);
    ivars->detached = true;
    ivars->core = NULL;
    IOLockUnlock(ivars->lock);
}

/* Validate the common request header; returns 0 or an ms_status_t. */
static uint32_t checkReq(MelonShimDriver *core, const struct ms_uc_req *h)
{
    if (h->abi != MS_UC_ABI) return MS_E_INVAL;
    if (h->generation != core->Generation()) return MS_E_STALE;
    return 0;
}

static OSData *makeOutput(size_t size, void **bytes)
{
    void *zero = IOMallocZero(size);
    if (!zero) return NULL;
    OSData *d = OSData::withBytes(zero, size);
    IOFree(zero, size);
    if (!d) return NULL;
    *bytes = const_cast<void *>(d->getBytesNoCopy());
    return d;
}

kern_return_t
MelonShimUserClient::ExternalMethod(uint64_t selector, IOUserClientMethodArguments * a,
                                    const IOUserClientMethodDispatch *, OSObject *, void *)
{
    static const struct { uint32_t in, out; } sizes[kMsUCMethodCount] = {
        [kMsUCGetInfo]      = { 0, sizeof(struct ms_uc_info) },
        [kMsUCClaim]        = { sizeof(struct ms_uc_req), sizeof(struct ms_uc_status_resp) },
        [kMsUCRelease]      = { sizeof(struct ms_uc_req), sizeof(struct ms_uc_status_resp) },
        [kMsUCConsoleRead]  = { sizeof(struct ms_uc_cons_read_req), sizeof(struct ms_uc_cons_read_resp) },
        [kMsUCConsoleWrite] = { sizeof(struct ms_uc_cons_write_req), sizeof(struct ms_uc_cons_write_resp) },
        [kMsUCReset]        = { sizeof(struct ms_uc_req), sizeof(struct ms_uc_status_resp) },
        [kMsUCDetach]       = { sizeof(struct ms_uc_req), sizeof(struct ms_uc_status_resp) },
        [kMsUCLogRead]      = { sizeof(struct ms_uc_log_req), sizeof(struct ms_uc_log_resp) },
        [kMsUCBench]        = { sizeof(struct ms_uc_bench_req), sizeof(struct ms_uc_bench_resp) },
        [kMsUCBootBegin]    = { sizeof(struct ms_uc_req), sizeof(struct ms_uc_status_resp) },
        [kMsUCBootWrite]    = { sizeof(struct ms_uc_boot_write_req), sizeof(struct ms_uc_boot_write_resp) },
        [kMsUCBootFinish]   = { sizeof(struct ms_uc_req), sizeof(struct ms_uc_boot_result_resp) },
        [kMsUCBootAbort]    = { sizeof(struct ms_uc_req), sizeof(struct ms_uc_boot_result_resp) },
        [kMsUCNetOpen]      = { sizeof(struct ms_uc_req), sizeof(struct ms_uc_status_resp) },
        [kMsUCNetClose]     = { sizeof(struct ms_uc_req), sizeof(struct ms_uc_status_resp) },
        [kMsUCNetRead]      = { sizeof(struct ms_uc_req), sizeof(struct ms_uc_net_read_resp) },
        [kMsUCNetWrite]     = { sizeof(struct ms_uc_net_write_req), sizeof(struct ms_uc_net_write_resp) },
    };
    if (!a || selector >= kMsUCMethodCount) return kIOReturnUnsupported;
    if (a->scalarInputCount || a->structureOutputDescriptor)
        return kIOReturnBadArgument;
    /* Only BootWrite and NetWrite take a large input; DriverKit delivers inputs above
     * 4 KiB as a memory descriptor, which we map read-only for the call. */
    if (a->structureInputDescriptor && selector != kMsUCBootWrite && selector != kMsUCNetWrite)
        return kIOReturnBadArgument;
    IOMemoryMap *inMap = NULL;
    const void *in = NULL;
    size_t inLen = 0;
    if (a->structureInputDescriptor) {
        if (a->structureInputDescriptor->CreateMapping(0, 0, 0, 0, 0, &inMap) != kIOReturnSuccess || !inMap)
            return kIOReturnNoMemory;
        in = (const void *)(uintptr_t)inMap->GetAddress();
        inLen = (size_t)inMap->GetLength();
    } else if (a->structureInput) {
        in = a->structureInput->getBytesNoCopy();
        inLen = a->structureInput->getLength();
    }
    bool sizeOk = selector == kMsUCBootWrite
        ? inLen >= sizes[selector].in &&
          inLen - sizes[selector].in == ((const struct ms_uc_boot_write_req *)in)->len &&
          ((const struct ms_uc_boot_write_req *)in)->len <= MS_UC_BOOT_CHUNK
        : selector == kMsUCNetWrite
        ? inLen >= sizes[selector].in &&
          inLen - sizes[selector].in == ((const struct ms_uc_net_write_req *)in)->len &&
          ((const struct ms_uc_net_write_req *)in)->len <= MS_UC_NET_WRITE_MAX
        : inLen == sizes[selector].in;
    /* GetInfo grows at the end. A bfctl built before it grew (a console that
     * has been running since) gets the part it knows. */
    size_t outLen = sizes[selector].out;
    if (selector == kMsUCGetInfo && a->structureOutputMaximumSize >= 64 &&
        a->structureOutputMaximumSize < outLen)
        outLen = a->structureOutputMaximumSize;
    if (!sizeOk || a->structureOutputMaximumSize < outLen) {
        if (inMap) inMap->release();
        return kIOReturnBadArgument;
    }

    void *out = NULL;
    OSData *output = makeOutput(sizes[selector].out, &out);
    if (!output || !out) {
        if (output) output->release();
        if (inMap) inMap->release();
        return kIOReturnNoMemory;
    }

    IOLockLock(ivars->lock);
    MelonShimDriver *core = ivars->detached ? NULL : ivars->core;
    if (!core) {
        IOLockUnlock(ivars->lock);
        output->release();
        if (inMap) inMap->release();
        return kIOReturnNotAttached;
    }
    switch (selector) {
    case kMsUCGetInfo:
        core->GetInfo(this, (struct ms_uc_info *)out);
        break;
    case kMsUCReset: {
        struct ms_uc_status_resp *r = (struct ms_uc_status_resp *)out;
        r->status = checkReq(core, (const struct ms_uc_req *)in);
        if (!r->status) r->status = core->Reset(this);
        break;
    }
    case kMsUCLogRead: {
        const struct ms_uc_log_req *q = (const struct ms_uc_log_req *)in;
        struct ms_uc_log_resp *r = (struct ms_uc_log_resp *)out;
        r->status = checkReq(core, &q->h);
        if (!r->status) r->status = core->LogRead(this, q->clear != 0, r);
        break;
    }
    case kMsUCBench: {
        const struct ms_uc_bench_req *q = (const struct ms_uc_bench_req *)in;
        struct ms_uc_bench_resp *r = (struct ms_uc_bench_resp *)out;
        r->status = checkReq(core, &q->h);
        if (!r->status) r->status = core->Bench(q->count, q->threads, r);
        break;
    }
    case kMsUCBootBegin: {
        struct ms_uc_status_resp *r = (struct ms_uc_status_resp *)out;
        r->status = checkReq(core, (const struct ms_uc_req *)in);
        if (!r->status) r->status = core->BootBegin(this);
        break;
    }
    case kMsUCBootWrite: {
        const struct ms_uc_boot_write_req *q = (const struct ms_uc_boot_write_req *)in;
        struct ms_uc_boot_write_resp *r = (struct ms_uc_boot_write_resp *)out;
        r->status = checkReq(core, &q->h);
        if (!r->status)
            r->status = core->BootWrite(this, (const uint8_t *)(q + 1), q->len, &r->accepted, &r->boot_bytes);
        break;
    }
    case kMsUCBootFinish:
    case kMsUCBootAbort: {
        struct ms_uc_boot_result_resp *r = (struct ms_uc_boot_result_resp *)out;
        r->status = checkReq(core, (const struct ms_uc_req *)in);
        if (!r->status) r->status = core->BootEnd(this, selector == kMsUCBootAbort, r);
        break;
    }
    case kMsUCDetach: {
        struct ms_uc_status_resp *r = (struct ms_uc_status_resp *)out;
        r->status = checkReq(core, (const struct ms_uc_req *)in);
        if (!r->status)
            r->status = core->Detach(this, (((const struct ms_uc_req *)in)->reserved & MS_UC_DETACH_FORCE) != 0);
        break;
    }
    case kMsUCClaim:
    case kMsUCRelease: {
        struct ms_uc_status_resp *r = (struct ms_uc_status_resp *)out;
        r->status = checkReq(core, (const struct ms_uc_req *)in);
        if (!r->status)
            r->status = selector == kMsUCClaim ? core->Claim(this) : core->Release(this);
        break;
    }
    case kMsUCNetOpen:
    case kMsUCNetClose: {
        struct ms_uc_status_resp *r = (struct ms_uc_status_resp *)out;
        r->status = checkReq(core, (const struct ms_uc_req *)in);
        if (!r->status) r->status = selector == kMsUCNetOpen ? core->NetOpen(this) : core->NetClose(this);
        break;
    }
    case kMsUCNetRead: {
        struct ms_uc_net_read_resp *r = (struct ms_uc_net_read_resp *)out;
        r->status = checkReq(core, (const struct ms_uc_req *)in);
        if (!r->status) r->status = core->NetRead(this, r);
        break;
    }
    case kMsUCNetWrite: {
        const struct ms_uc_net_write_req *q = (const struct ms_uc_net_write_req *)in;
        struct ms_uc_net_write_resp *r = (struct ms_uc_net_write_resp *)out;
        r->status = checkReq(core, &q->h);
        if (!r->status)
            r->status = core->NetWrite(this, (const uint8_t *)(q + 1), q->len, &r->accepted);
        break;
    }
    case kMsUCConsoleRead: {
        const struct ms_uc_cons_read_req *q = (const struct ms_uc_cons_read_req *)in;
        struct ms_uc_cons_read_resp *r = (struct ms_uc_cons_read_resp *)out;
        r->status = checkReq(core, &q->h);
        if (!r->status) r->status = core->ConsoleRead(this, q->max, r);
        break;
    }
    case kMsUCConsoleWrite: {
        const struct ms_uc_cons_write_req *q = (const struct ms_uc_cons_write_req *)in;
        struct ms_uc_cons_write_resp *r = (struct ms_uc_cons_write_resp *)out;
        r->status = checkReq(core, &q->h);
        if (!r->status && q->len > MS_UC_CONS_MAX) r->status = MS_E_INVAL;
        if (!r->status) r->status = core->ConsoleWrite(this, q->data, q->len, &r->accepted);
        break;
    }
    }
    IOLockUnlock(ivars->lock);
    if (inMap) inMap->release();
    if (outLen < sizes[selector].out) {
        OSData *cut = OSData::withBytes(out, outLen);
        output->release();
        if (!cut) return kIOReturnNoMemory;
        output = cut;
    }
    a->structureOutput = output; /* released by DriverKit */
    return kIOReturnSuccess;
}
