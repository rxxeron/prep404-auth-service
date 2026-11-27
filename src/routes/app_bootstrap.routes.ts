import { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { Pool } from 'pg';
import { RedisService } from '../redis/redis.service';
import { sendInternalError } from '../services/http_errors';

export const appBootstrapRoutes: FastifyPluginAsync<{ db: Pool; redis: RedisService }> = async (
  app: FastifyInstance,
  opts: { db: Pool; redis: RedisService }
) => {
  const { db, redis } = opts;
  const BOOTSTRAP_CACHE_KEY = 'app:bootstrap:v1';

  // ===========================================================================
  // 1. UNIFIED SERVER-DRIVEN APP BOOTSTRAP (/api/v1/app/bootstrap)
  // ===========================================================================
  app.get('/api/v1/app/bootstrap', async (req: FastifyRequest<{ Querystring: { forceRefresh?: string } }>, reply: FastifyReply) => {
    try {
      const force = req.query.forceRefresh === 'true' || req.query.forceRefresh === '1';
      if (!force) {
        const cached = await redis.get(BOOTSTRAP_CACHE_KEY);
        if (cached) {
          return reply.send({ success: true, source: 'cache', ...JSON.parse(cached) });
        }
      }

      const [
        configRes,
        uniRes,
        unitsRes,
        progsRes,
        cyclesRes,
        patternsRes,
        linksRes,
        plansRes,
        subjectsRes,
      ] = await Promise.all([
        db.query(`SELECT config_key, config_value FROM public.app_remote_config;`).catch(() => ({ rows: [] as any[] })),
        db.query(`
          SELECT
            id,
            code,
            slug,
            short_name AS "shortName",
            full_name AS "fullName",
            logo_url AS "logoUrl",
            campus_location AS "campusLocation",
            exam_format_type AS "examFormatType",
            exam_pattern_summary AS "examPatternSummary",
            COALESCE(theme_gradient_hex, ARRAY['#542747', '#7A3667', '#FF7A36']) AS "themeGradientHex",
            COALESCE(accent_color_hex, '#FF7A36') AS "accentColorHex",
            COALESCE(default_department_label, 'Faculty of Engineering & Sciences') AS "defaultDepartmentLabel"
          FROM public.universities
          WHERE is_active = true
          ORDER BY full_name ASC;
        `).catch(() => ({ rows: [] as any[] })),
        db.query(`
          SELECT id, university_id AS "universityId", name, short_code AS "shortCode", slug
          FROM public.academic_units
          ORDER BY name ASC;
        `).catch(() => ({ rows: [] as any[] })),
        db.query(`
          SELECT id, university_id AS "universityId", academic_unit_id AS "academicUnitId",
                 name, slug, track_category AS "trackCategory", degree_type AS "degreeType"
          FROM public.programs
          WHERE is_active = true
          ORDER BY name ASC;
        `).catch(() => ({ rows: [] as any[] })),
        db.query(`
          SELECT id, university_id AS "universityId", season, academic_year AS "academicYear",
                 slot_number AS "slotNumber", slot_title AS "slotTitle",
                 application_deadline AS "applicationDeadline", exam_date AS "examDate",
                 exam_time AS "examTime", application_fee AS "applicationFee",
                 venue, notes, status
          FROM public.admission_cycles
          ORDER BY exam_date ASC NULLS LAST;
        `).catch(() => ({ rows: [] as any[] })),
        db.query(`
          SELECT id, university_id AS "universityId", pattern_name AS "patternName",
                 slug, test_archetype AS "testArchetype", total_marks AS "totalMarks",
                 duration_minutes AS "durationMinutes",
                 has_negative_marking AS "hasNegativeMarking",
                 negative_marking_penalty AS "negativeMarkingPenalty",
                 sections
          FROM public.admission_test_patterns;
        `).catch(() => ({ rows: [] as any[] })),
        db.query(`
          SELECT id, platform, title, description, url, icon_name, sort_order, is_active
          FROM public.community_links
          WHERE is_active = true
          ORDER BY sort_order ASC, title ASC;
        `).catch(() => ({ rows: [] as any[] })),
        db.query(`
          SELECT slug, tier, name, tagline, price_bdt AS "priceBdt",
                 original_price_bdt AS "originalPriceBdt", billing_period AS "billingPeriod",
                 duration_days AS "durationDays", badge_text AS "badgeText",
                 features, entitlements, sort_order AS "sortOrder"
          FROM public.subscription_plans
          WHERE is_active = true
          ORDER BY sort_order ASC, price_bdt ASC;
        `).catch(() => ({ rows: [] as any[] })),
        db.query(`
          SELECT id, name, slug
          FROM public.academic_subjects
          ORDER BY name ASC;
        `).catch(() => ({ rows: [] as any[] })),
      ]);

      const configMap: Record<string, any> = {};
      for (const row of configRes.rows) {
        configMap[row.config_key] = row.config_value;
      }

      const unitsByUni = new Map<string, any[]>();
      for (const u of unitsRes.rows) {
        const list = unitsByUni.get(u.universityId) || [];
        list.push(u);
        unitsByUni.set(u.universityId, list);
      }

      const progsByUni = new Map<string, any[]>();
      for (const p of progsRes.rows) {
        const list = progsByUni.get(p.universityId) || [];
        list.push(p);
        progsByUni.set(p.universityId, list);
      }

      const cyclesByUni = new Map<string, any[]>();
      for (const c of cyclesRes.rows) {
        const list = cyclesByUni.get(c.universityId) || [];
        list.push(c);
        cyclesByUni.set(c.universityId, list);
      }

      const patternsByUni = new Map<string, any[]>();
      for (const pt of patternsRes.rows) {
        const list = patternsByUni.get(pt.universityId) || [];
        list.push(pt);
        patternsByUni.set(pt.universityId, list);
      }

      const universities = uniRes.rows.map((u: any) => ({
        ...u,
        academic_units: unitsByUni.get(u.id) || [],
        programs: progsByUni.get(u.id) || [],
        admission_cycles: cyclesByUni.get(u.id) || [],
        admission_test_patterns: patternsByUni.get(u.id) || [],
      }));

      const payload = {
        timestamp: new Date().toISOString(),
        platformSettings: configMap.platform_settings || {
          minSupportedVersion: '1.0.0',
          latestVersion: '1.0.0',
          maintenanceMode: false,
          maintenanceMessage: '',
          checkoutMode: 'sandbox',
        },
        featureFlags: configMap.feature_flags || {
          enableAiMentor: true,
          enable1v1Battle: true,
          enablePrintableOmr: true,
          enableBkashCheckout: true,
          enableNagadCheckout: true,
          enableCardCheckout: true,
          enableDashboardPromos: true,
        },
        dashboardLayout: configMap.dashboard_layout || {
          sections: [
            { id: 'hero_journey', enabled: true, order: 1 },
            { id: 'promo_banners', enabled: true, order: 2 },
            { id: 'target_universities', enabled: true, order: 3 },
            { id: 'today_live_test', enabled: true, order: 4 },
            { id: 'quick_actions', enabled: true, order: 5 },
            { id: 'section_patterns', enabled: true, order: 6 },
            { id: 'pvp_battle_banner', enabled: true, order: 7 },
          ],
          promotionalBanners: [],
        },
        aiStarterPrompts: Array.isArray(configMap.ai_starter_prompts) ? configMap.ai_starter_prompts : [],
        universities,
        communityLinks: linksRes.rows,
        subscriptionPlans: plansRes.rows,
        academicSubjects: subjectsRes.rows,
      };

      await redis.set(BOOTSTRAP_CACHE_KEY, JSON.stringify(payload), 300);
      return reply.send({ success: true, source: 'database', ...payload });
    } catch (err) {
      return sendInternalError(reply, err);
    }
  });

  // ===========================================================================
  // 2. ADMINISTRATIVE LOCATIONS CATALOG (/api/v1/catalog/locations)
  // ===========================================================================
  app.get<{
    Querystring: { divisionId?: string; districtId?: string };
  }>('/api/v1/catalog/locations', async (req, reply) => {
    try {
      const { divisionId, districtId } = req.query;
      const cacheKey = `catalog:locations:div=${divisionId || 'all'}:dist=${districtId || 'all'}`;
      const cached = await redis.get(cacheKey);
      if (cached) {
        return reply.send({ success: true, source: 'cache', ...JSON.parse(cached) });
      }

      if (districtId) {
        const res = await db.query(
          `SELECT id, district_id, name_en, name_bn
           FROM public.thanas
           WHERE district_id = $1
           ORDER BY name_en ASC;`,
          [districtId]
        );
        const data = { thanas: res.rows };
        await redis.set(cacheKey, JSON.stringify(data), 3600);
        return reply.send({ success: true, source: 'database', ...data });
      }

      if (divisionId) {
        const res = await db.query(
          `SELECT id, division_id, name_en, name_bn
           FROM public.districts
           WHERE division_id = $1
           ORDER BY name_en ASC;`,
          [divisionId]
        );
        const data = { districts: res.rows };
        await redis.set(cacheKey, JSON.stringify(data), 3600);
        return reply.send({ success: true, source: 'database', ...data });
      }

      const [divs, dists] = await Promise.all([
        db.query(`SELECT id, name_en, name_bn, code FROM public.divisions ORDER BY name_en ASC;`),
        db.query(`SELECT id, division_id, name_en, name_bn FROM public.districts ORDER BY name_en ASC;`),
      ]);
      const data = { divisions: divs.rows, districts: dists.rows };
      await redis.set(cacheKey, JSON.stringify(data), 3600);
      return reply.send({ success: true, source: 'database', ...data });
    } catch (err) {
      return sendInternalError(reply, err);
    }
  });

  // ===========================================================================
  // 3. BANBEIS & ENGLISH MEDIUM INSTITUTIONS SEARCH (/api/v1/catalog/institutions)
  // ===========================================================================
  app.get<{
    Querystring: {
      q?: string;
      medium?: 'hsc' | 'english';
      isCollege?: string;
      board?: string;
      limit?: string;
    };
  }>('/api/v1/catalog/institutions', async (req, reply) => {
    try {
      const q = (req.query.q || '').trim();
      const medium = req.query.medium === 'english' ? 'english' : 'hsc';
      const isCollege = req.query.isCollege !== 'false';
      const board = (req.query.board || '').trim().toLowerCase();
      const limit = Math.min(250, Math.max(1, parseInt(req.query.limit || '50', 10) || 50));

      if (medium === 'english') {
        const params: any[] = [];
        const clauses: string[] = [];
        if (board === 'cambridge') {
          clauses.push(`is_cambridge = true`);
        } else if (board === 'edexcel') {
          clauses.push(`is_edexcel = true`);
        }
        if (isCollege) {
          clauses.push(`has_a_level = true`);
        } else {
          clauses.push(`has_o_level = true`);
        }
        if (q.length >= 2) {
          params.push(`${q.split(/\s+/).filter(Boolean).join('%')}%`);
          clauses.push(`name_en ILIKE $${params.length}`);
        }
        params.push(limit);
        const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
        const res = await db.query(
          `SELECT id, code AS eiin, name_en, name_bn, district_name,
                  is_cambridge, is_edexcel, has_o_level AS is_school, has_a_level AS is_college
           FROM public.english_medium_institutions
           ${whereSql}
           ORDER BY name_en ASC
           LIMIT $${params.length};`,
          params
        );
        return reply.send({ success: true, institutions: res.rows });
      }

      // BANBEIS HSC/SSC Institutions
      const params: any[] = [];
      const clauses: string[] = [];
      if (isCollege) {
        clauses.push(`(is_college = true OR is_madrasa = true)`);
      } else {
        clauses.push(`(is_school = true OR is_madrasa = true)`);
      }

      if (q.length >= 2 || q.includes(' ')) {
        if (/^\d+$/.test(q)) {
          params.push(`${q}%`);
          clauses.push(`eiin ILIKE $${params.length}`);
        } else {
          const pattern = `${q.split(/\s+/).filter(Boolean).join('%')}%`;
          const isBangla = /[\u0980-\u09FF]/.test(q);
          params.push(pattern);
          clauses.push(`${isBangla ? 'name_bn' : 'name_en'} ILIKE $${params.length}`);
        }
      }
      params.push(limit);
      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const res = await db.query(
        `SELECT id, eiin, name_en, name_bn, is_college, is_school, is_madrasa
         FROM public.institutions
         ${whereSql}
         ORDER BY name_en ASC
         LIMIT $${params.length};`,
        params
      );
      return reply.send({ success: true, institutions: res.rows });
    } catch (err) {
      return sendInternalError(reply, err);
    }
  });

  // ===========================================================================
  // 4. ACTIVE ACADEMIC BATCHES & SUBJECTS (/api/v1/catalog/batches)
  // ===========================================================================
  app.get<{ Querystring: { medium?: string } }>('/api/v1/catalog/batches', async (req, reply) => {
    try {
      const medium = (req.query.medium || '').trim().toLowerCase();
      const cacheKey = `catalog:batches:${medium || 'all'}`;
      const cached = await redis.get(cacheKey);
      if (cached) {
        return reply.send({ success: true, source: 'cache', batches: JSON.parse(cached) });
      }

      const params: any[] = [];
      let mediumSql = '';
      if (medium === 'bangla' || medium === 'english') {
        params.push(medium);
        mediumSql = `AND medium = $1`;
      }
      const res = await db.query(
        `SELECT id, label, batch_year, medium, level_type, is_second_timer, sort_order
         FROM public.academic_batches
         WHERE is_active = true ${mediumSql}
         ORDER BY label ASC;`,
        params
      );
      await redis.set(cacheKey, JSON.stringify(res.rows), 3600);
      return reply.send({ success: true, source: 'database', batches: res.rows });
    } catch (err) {
      return sendInternalError(reply, err);
    }
  });
};
