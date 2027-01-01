WITH targets AS MATERIALIZED (
    SELECT h.id,h.revision,v.digital,jsonb_build_array(h.home,h.id,h.revision,v.digital,d.revision)::text AS key
    FROM home_papers h
    LEFT JOIN receipt_versions v ON v.scan=h.id
    LEFT JOIN home_papers d ON d.id=v.digital
    WHERE h.home=$1 AND h.state='deleted' AND h.deleted_on IS NOT NULL AND h.deleted_at IS NOT NULL
      AND NOT EXISTS (SELECT FROM receipt_versions WHERE digital=h.id)
      AND (v.digital IS NULL OR (d.home=h.home AND d.state='deleted'
                                 AND d.deleted_at IS NOT NULL AND d.deleted_on IS NOT NULL))
)
