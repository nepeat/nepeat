/* Real libsai C API, fake IFCS and Credo. sai_check.py checks the independent
 * PHY state at each marker before permitting the next SAI operation. */
#include <sai.h>
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define OK(op) do { sai_status_t rc = (op); if (rc) { \
    fprintf(stderr, "line %d: %s returned %d\n", __LINE__, #op, rc); exit(1); } } while (0)
#define ARRAY(a) (sizeof(a) / sizeof((a)[0])), (a)

static sai_macsec_api_t *ms;
static sai_acl_api_t *acl;
static sai_port_api_t *port;
static sai_object_id_t sw, cage;
static const char *profile(sai_switch_profile_id_t id, const char *name)
{
    (void)id;
    return getenv(name);
}

static void check(const char *phase)
{
    puts(phase);
    fflush(stdout);
    if (getchar() != '\n') exit(1);
}

struct side { sai_object_id_t parent, mp, flow, sc, table, entry; };

static sai_object_id_t make_port(int direction, sai_object_id_t id, sai_status_t expect)
{
    sai_attribute_t attrs[] = {
        { .id=SAI_MACSEC_PORT_ATTR_PORT_ID, .value.oid=id },
        { .id=SAI_MACSEC_PORT_ATTR_MACSEC_DIRECTION, .value.s32=direction },
    };
    sai_object_id_t mp = 0;
    sai_status_t rc = ms->create_macsec_port(&mp, sw, ARRAY(attrs));
    if (rc != expect) { fprintf(stderr, "create port returned %d, expected %d\n", rc, expect); exit(1); }
    return mp;
}

static struct side setup(int dir)
{
    struct side s = {0};
    bool tx = dir == SAI_MACSEC_DIRECTION_EGRESS;
    sai_attribute_t d = { .id=SAI_MACSEC_ATTR_DIRECTION, .value.s32=dir };
    OK(ms->create_macsec(&s.parent, sw, 1, &d));
    s.mp = make_port(dir, cage, SAI_STATUS_SUCCESS);
    d.id = SAI_MACSEC_FLOW_ATTR_MACSEC_DIRECTION;
    OK(ms->create_macsec_flow(&s.flow, sw, 1, &d));
    sai_attribute_t sc[] = {
        { .id=SAI_MACSEC_SC_ATTR_MACSEC_DIRECTION, .value.s32=dir },
        { .id=SAI_MACSEC_SC_ATTR_FLOW_ID, .value.oid=s.flow },
        { .id=SAI_MACSEC_SC_ATTR_MACSEC_SCI },
        { .id=SAI_MACSEC_SC_ATTR_MACSEC_CIPHER_SUITE,
          .value.s32=tx ? SAI_MACSEC_CIPHER_SUITE_GCM_AES_128 : SAI_MACSEC_CIPHER_SUITE_GCM_AES_XPN_256 },
        { .id=SAI_MACSEC_SC_ATTR_MACSEC_REPLAY_PROTECTION_ENABLE, .value.booldata=true },
        { .id=SAI_MACSEC_SC_ATTR_MACSEC_REPLAY_PROTECTION_WINDOW, .value.u32=64 },
    };
    /* SONiC MACsecSCI decodes the wire hex directly into the u64's storage. */
    const uint8_t sci[] = {0x02, 0x45, 0x67, 0x89, 0xab, 0xcd, 0x00, 0x01};
    memcpy(&sc[2].value.u64, sci, sizeof(sci));
    OK(ms->create_macsec_sc(&s.sc, sw, tx ? 4 : 6, sc));
    sai_attribute_t stage = { .id=SAI_ACL_TABLE_ATTR_ACL_STAGE,
        .value.s32=tx ? SAI_ACL_STAGE_EGRESS_MACSEC : SAI_ACL_STAGE_INGRESS_MACSEC };
    OK(acl->create_acl_table(&s.table, sw, 1, &stage));
    sai_attribute_t bind = { .id=tx ? SAI_PORT_ATTR_EGRESS_MACSEC_ACL : SAI_PORT_ATTR_INGRESS_MACSEC_ACL,
        .value.oid=s.table };
    OK(port->set_port_attribute(cage, &bind));
    sai_attribute_t entry[] = {
        { .id=SAI_ACL_ENTRY_ATTR_TABLE_ID, .value.oid=s.table },
        { .id=SAI_ACL_ENTRY_ATTR_ACTION_MACSEC_FLOW, .value.aclaction={.enable=true, .parameter.oid=s.flow} },
    };
    OK(acl->create_acl_entry(&s.entry, sw, ARRAY(entry)));
    return s;
}

static sai_object_id_t add_sa(struct side *s, int dir, int an, uint64_t pn, sai_status_t expect)
{
    bool tx = dir == SAI_MACSEC_DIRECTION_EGRESS;
    sai_attribute_t attrs[] = {
        { .id=SAI_MACSEC_SA_ATTR_SC_ID, .value.oid=s->sc },
        { .id=SAI_MACSEC_SA_ATTR_MACSEC_DIRECTION, .value.s32=dir },
        { .id=SAI_MACSEC_SA_ATTR_AN, .value.u8=an },
        { .id=tx ? SAI_MACSEC_SA_ATTR_CONFIGURED_EGRESS_XPN : SAI_MACSEC_SA_ATTR_MINIMUM_INGRESS_XPN, .value.u64=pn },
        { .id=SAI_MACSEC_SA_ATTR_SAK }, { .id=SAI_MACSEC_SA_ATTR_AUTH_KEY },
        { .id=SAI_MACSEC_SA_ATTR_SALT }, { .id=SAI_MACSEC_SA_ATTR_MACSEC_SSCI, .value.u32=17 },
    };
    memset(attrs[4].value.macsecsak, 0x31 + an, sizeof(attrs[4].value.macsecsak));
    memset(attrs[5].value.macsecauthkey, 0x44, sizeof(attrs[5].value.macsecauthkey));
    sai_object_id_t sa;
    sai_status_t rc = ms->create_macsec_sa(&sa, sw, tx ? 6 : 8, attrs);
    if (rc != expect) { fprintf(stderr, "create SA returned %d, expected %d\n", rc, expect); exit(1); }
    if (rc) return SAI_NULL_OBJECT_ID;
    sai_attribute_t got = { .id=SAI_MACSEC_SA_ATTR_CURRENT_XPN };
    OK(ms->get_macsec_sa_attribute(sa, 1, &got));
    assert(got.value.u64 == pn - 1 + (tx ? 0 : 64));
    got.id = tx ? SAI_MACSEC_SA_ATTR_CONFIGURED_EGRESS_XPN : SAI_MACSEC_SA_ATTR_MINIMUM_INGRESS_XPN;
    OK(ms->get_macsec_sa_attribute(sa, 1, &got));
    assert(got.value.u64 == pn);
    return sa;
}

int main(int argc, char **argv)
{
    sai_service_method_table_t svc = { .profile_get_value=profile };
    OK(sai_api_initialize(0, &svc));
    sai_switch_api_t *switch_api;
    OK(sai_api_query(SAI_API_SWITCH, (void **)&switch_api));
    OK(sai_api_query(SAI_API_MACSEC, (void **)&ms));
    OK(sai_api_query(SAI_API_ACL, (void **)&acl));
    OK(sai_api_query(SAI_API_PORT, (void **)&port));
    sai_attribute_t init = { .id=SAI_SWITCH_ATTR_INIT_SWITCH, .value.booldata=true };
    if (argc == 2 && !strcmp(argv[1], "missing-server"))
        return switch_api->create_switch(&sw, 1, &init) == SAI_STATUS_FAILURE ? 0 : 1;
    OK(switch_api->create_switch(&sw, 1, &init));
    check("start");
    sai_object_id_t ports[32];
    sai_attribute_t list = { .id=SAI_SWITCH_ATTR_PORT_LIST, .value.objlist={.count=32, .list=ports} };
    OK(switch_api->get_switch_attribute(sw, 1, &list));
    assert(list.value.objlist.count == 32);
    cage = ports[2];
    make_port(SAI_MACSEC_DIRECTION_EGRESS, ports[16], SAI_STATUS_NOT_SUPPORTED);
    struct side tx = setup(SAI_MACSEC_DIRECTION_EGRESS);
    sai_object_id_t old = add_sa(&tx, SAI_MACSEC_DIRECTION_EGRESS, 0, 7, SAI_STATUS_SUCCESS);
    check("tx");
    struct side rx = setup(SAI_MACSEC_DIRECTION_INGRESS);
    check("rx-created");
    add_sa(&rx, SAI_MACSEC_DIRECTION_INGRESS, 0, 0x100000021ULL, SAI_STATUS_FAILURE);
    check("rx-rejected");
    sai_object_id_t receive = add_sa(&rx, SAI_MACSEC_DIRECTION_INGRESS, 0, 0x100000021ULL, SAI_STATUS_SUCCESS);
    check("both");
    sai_attribute_t floor = { .id=SAI_MACSEC_SA_ATTR_MINIMUM_INGRESS_XPN, .value.u64=0x100000090ULL };
    OK(ms->set_macsec_sa_attribute(receive, &floor));
    floor.value.u64 = 1;
    OK(ms->set_macsec_sa_attribute(receive, &floor));
    OK(ms->get_macsec_sa_attribute(receive, 1, &floor));
    assert(floor.value.u64 == 0x100000090ULL);
    sai_object_id_t new_tx = add_sa(&tx, SAI_MACSEC_DIRECTION_EGRESS, 1, 11, SAI_STATUS_SUCCESS);
    OK(ms->remove_macsec_sa(old));
    check("rekey");
    OK(ms->remove_macsec_port(tx.mp));
    check("rx-only");
    OK(ms->remove_macsec_sa(new_tx));
    OK(ms->remove_macsec_sa(receive));
    OK(ms->remove_macsec_port(rx.mp));
    check("done");
    OK(switch_api->remove_switch(sw));
    OK(sai_api_uninitialize());
}
