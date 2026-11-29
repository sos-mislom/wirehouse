import crypto from "node:crypto";

/** Direct SQL, so high-volume diagnostics never enter business row snapshots. */
export function createObservabilityRepository({ readClient, writeClient, poolState }) {
  return {
    async operationalDiagnostic({ userId, sessionId, kind, platform, releaseVersion, requestId, traceId }) {
      const client = writeClient();
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`diagnostics:${userId}`]);
      const { rows } = await client.query(
        `INSERT INTO warehouse.client_diagnostics(id,user_id,auth_session_id,kind,platform,release_version,request_id,trace_id)
         SELECT $1,s.user_id,s.id,$4,$5,$6,$7,$8 FROM warehouse.auth_sessions s JOIN warehouse.users u ON u.id=s.user_id
         WHERE s.id=$3 AND s.user_id=$2 AND s.revoked_at IS NULL AND s.expires_at>now() AND u.is_active=1
           AND (SELECT count(*) FROM warehouse.client_diagnostics d WHERE d.user_id=$2 AND d.created_at>now()-interval '1 minute')<30
         RETURNING id,created_at`,
        [crypto.randomUUID(), userId, sessionId, kind, platform, releaseVersion, requestId, traceId],
      );
      return rows[0] ?? null;
    },
    async operationalState() {
      const client = readClient();
      const { rows: queues } = await client.query(`
        SELECT 'exchange_inbox' kind,count(*) FILTER(WHERE e.status='pending')::int pending,
          count(*) FILTER(WHERE e.status='failed')::int failed,
          COALESCE(EXTRACT(EPOCH FROM now()-MIN(e.created_at) FILTER(WHERE e.status<>'applied')),0)::float8 oldest_seconds
          FROM warehouse.exchange_inbox e JOIN warehouse.accounting_sources s ON s.id=e.source_id AND s.active
        UNION ALL
        SELECT 'exchange_outbox',count(*) FILTER(WHERE e.status='pending')::int,
          count(*) FILTER(WHERE e.status='failed')::int,
          COALESCE(EXTRACT(EPOCH FROM now()-MIN(e.created_at) FILTER(WHERE e.status<>'applied')),0)::float8
          FROM warehouse.exchange_outbox e JOIN warehouse.accounting_sources s ON s.id=e.source_id AND s.active
        UNION ALL
        SELECT 'notifications',count(*) FILTER(WHERE status IN ('pending','sending'))::int,
          count(*) FILTER(WHERE status IN ('failed','unknown'))::int,
          COALESCE(EXTRACT(EPOCH FROM now()-MIN(created_at) FILTER(WHERE status IN ('pending','sending','failed','unknown'))),0)::float8
          FROM warehouse.notification_deliveries WHERE channel<>'in_app'
      `);
      const { rows: clients } = await client.query(`SELECT kind,platform,count(*)::int count FROM warehouse.client_diagnostics WHERE created_at>now()-interval '5 minutes' GROUP BY kind,platform ORDER BY kind,platform`);
      const { rows: integrations } = await client.query(`SELECT c.service,count(*)::int configured,count(*) FILTER(WHERE c.state='open')::int unavailable,count(*) FILTER(WHERE c.state='half_open')::int probing FROM warehouse.integration_circuits c LEFT JOIN warehouse.accounting_sources s ON s.id=c.source_id WHERE c.service IN ('one_c','telegram','vk','smtp','sms','push','scanner') AND(c.source_id IS NULL OR s.active) GROUP BY c.service ORDER BY c.service`);
      const { rows: incidents } = await client.query(`SELECT id,incident_key,service,severity,state,value,threshold,opened_at,last_seen_at,resolved_at,occurrences FROM warehouse.operational_incidents ORDER BY CASE state WHEN 'open' THEN 0 ELSE 1 END,last_seen_at DESC LIMIT 100`);
      return { queues, clients, integrations, incidents, pool: poolState() };
    },
    async operationalSyncIncidents(facts) {
      const client = writeClient(), transitions = [];
      const lock = await client.query("SELECT pg_try_advisory_xact_lock(782144,31) locked");
      if (!lock.rows[0].locked) return [];
      for (const fact of facts) {
        const { rows } = await client.query("SELECT * FROM warehouse.operational_incidents WHERE incident_key=$1 FOR UPDATE", [fact.key]);
        const previous = rows[0];
        if (!fact.active) {
          if (previous?.state === "open") {
            await client.query("UPDATE warehouse.operational_incidents SET state='resolved',resolved_at=now(),last_seen_at=now(),value=$2 WHERE incident_key=$1", [fact.key, fact.value]);
            transitions.push({ key: fact.key, service: fact.service, state: "resolved" });
          }
          continue;
        }
        await client.query(`INSERT INTO warehouse.operational_incidents(id,incident_key,service,severity,state,value,threshold,opened_at,last_seen_at)
          VALUES($1,$2,$3,$4,'open',$5,$6,now(),now()) ON CONFLICT(incident_key) DO UPDATE SET
            service=EXCLUDED.service,severity=EXCLUDED.severity,state='open',value=EXCLUDED.value,threshold=EXCLUDED.threshold,
            opened_at=CASE WHEN operational_incidents.state='open' THEN operational_incidents.opened_at ELSE now() END,
            occurrences=operational_incidents.occurrences+CASE WHEN operational_incidents.state='resolved' THEN 1 ELSE 0 END,
            last_seen_at=now(),resolved_at=NULL`, [crypto.randomUUID(), fact.key, fact.service, fact.severity, fact.value, fact.threshold]);
        if (!previous || previous.state !== "open" || previous.severity !== fact.severity)
          transitions.push({ key: fact.key, service: fact.service, severity: fact.severity, state: "open" });
      }
      await client.query("DELETE FROM warehouse.client_diagnostics WHERE created_at<now()-interval '14 days'");
      return transitions;
    },
  };
}
