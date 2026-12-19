import { BadRequestException, Inject, Injectable, NotFoundException, forwardRef } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type { OpsDataScope } from "./auth.service.js";
import { DatabaseService } from "./database.service.js";
import { OpsService } from "./ops.service.js";

type RecordBody = Record<string, unknown>;

const AUDIENCES = new Set(["rider", "driver", "both"]);

// A YouTube id is 11 chars of [A-Za-z0-9_-]. HR may paste a full watch/share/embed
// URL or the bare id; pull the id out of any of the common forms.
function extractYoutubeId(input: string): string | null {
  const raw = String(input || "").trim();
  if (!raw) return null;
  if (/^[A-Za-z0-9_-]{11}$/.test(raw)) return raw;
  const patterns = [
    /[?&]v=([A-Za-z0-9_-]{11})/,          // watch?v=ID
    /youtu\.be\/([A-Za-z0-9_-]{11})/,      // youtu.be/ID
    /\/embed\/([A-Za-z0-9_-]{11})/,        // /embed/ID
    /\/shorts\/([A-Za-z0-9_-]{11})/,       // /shorts/ID
    /\/live\/([A-Za-z0-9_-]{11})/          // /live/ID
  ];
  for (const pattern of patterns) {
    const match = raw.match(pattern);
    if (match) return match[1];
  }
  return null;
}

@Injectable()
export class TrainingService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(forwardRef(() => OpsService)) private readonly ops: OpsService
  ) {}

  private id(prefix: string) {
    return `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 26)}`;
  }

  private now() {
    return new Date().toISOString();
  }

  /* ---------------- HR config (system-admin) ---------------- */

  async listVideos() {
    return this.db.many(
      `SELECT training_video_id, youtube_video_id, title, audience, display_order, required, created_at, updated_at
       FROM ops_training_videos
       ORDER BY display_order ASC, created_at ASC`
    );
  }

  async createVideo(body: RecordBody, actorPersonId: string) {
    const youtubeId = extractYoutubeId(String(body.youtube_video_id ?? body.youtube_url ?? ""));
    if (!youtubeId) throw new BadRequestException("Enter a valid YouTube link or 11-character video id.");
    const title = String(body.title ?? "").trim();
    if (!title) throw new BadRequestException("A title is required.");
    const audience = String(body.audience ?? "both").toLowerCase();
    if (!AUDIENCES.has(audience)) throw new BadRequestException("audience must be one of: rider, driver, both.");
    const required = body.required === undefined ? true : Boolean(body.required);
    const displayOrder = body.display_order === undefined || body.display_order === null
      ? await this.nextOrder()
      : Number(body.display_order);
    if (!Number.isInteger(displayOrder) || displayOrder < 0) {
      throw new BadRequestException("display_order must be a non-negative whole number.");
    }
    const record = {
      training_video_id: this.id("training"),
      youtube_video_id: youtubeId,
      title,
      audience,
      display_order: displayOrder,
      required,
      created_by_person_id: actorPersonId,
      created_at: this.now(),
      updated_at: this.now()
    };
    await this.db.exec(
      `INSERT INTO ops_training_videos
        (training_video_id, youtube_video_id, title, audience, display_order, required, created_by_person_id, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      Object.values(record)
    );
    await this.ops.audit("training_video.created", "training_video", record.training_video_id, null, record, actorPersonId);
    return record;
  }

  async updateVideo(trainingVideoId: string, body: RecordBody, actorPersonId: string) {
    const existing = await this.db.one<any>(
      "SELECT * FROM ops_training_videos WHERE training_video_id = $1", [trainingVideoId]
    );
    if (!existing) throw new NotFoundException("That training video does not exist.");

    const patch: Record<string, unknown> = {};
    if (body.youtube_video_id !== undefined || body.youtube_url !== undefined) {
      const youtubeId = extractYoutubeId(String(body.youtube_video_id ?? body.youtube_url ?? ""));
      if (!youtubeId) throw new BadRequestException("Enter a valid YouTube link or 11-character video id.");
      patch.youtube_video_id = youtubeId;
    }
    if (body.title !== undefined) {
      const title = String(body.title).trim();
      if (!title) throw new BadRequestException("A title is required.");
      patch.title = title;
    }
    if (body.audience !== undefined) {
      const audience = String(body.audience).toLowerCase();
      if (!AUDIENCES.has(audience)) throw new BadRequestException("audience must be one of: rider, driver, both.");
      patch.audience = audience;
    }
    if (body.required !== undefined) patch.required = Boolean(body.required);
    if (body.display_order !== undefined && body.display_order !== null) {
      const order = Number(body.display_order);
      if (!Number.isInteger(order) || order < 0) throw new BadRequestException("display_order must be a non-negative whole number.");
      patch.display_order = order;
    }
    if (!Object.keys(patch).length) return existing;

    patch.updated_at = this.now();
    const columns = Object.keys(patch);
    const setClause = columns.map((col, index) => `${col} = $${index + 2}`).join(", ");
    await this.db.exec(
      `UPDATE ops_training_videos SET ${setClause} WHERE training_video_id = $1`,
      [trainingVideoId, ...columns.map((col) => patch[col])]
    );
    const updated = await this.db.one<any>("SELECT * FROM ops_training_videos WHERE training_video_id = $1", [trainingVideoId]);
    await this.ops.audit("training_video.updated", "training_video", trainingVideoId, existing, updated, actorPersonId);
    return updated;
  }

  async deleteVideo(trainingVideoId: string, actorPersonId: string) {
    const existing = await this.db.one<any>(
      "SELECT * FROM ops_training_videos WHERE training_video_id = $1", [trainingVideoId]
    );
    if (!existing) throw new NotFoundException("That training video does not exist.");
    // Keep completion history (it is operator ramp-up data); only remove the config
    // row so it leaves the gate and the rewatch list.
    await this.db.exec("DELETE FROM ops_training_videos WHERE training_video_id = $1", [trainingVideoId]);
    await this.ops.audit("training_video.deleted", "training_video", trainingVideoId, existing, null, actorPersonId);
    return { deleted: true, training_video_id: trainingVideoId };
  }

  private async nextOrder(): Promise<number> {
    const row = await this.db.one<{ next: number }>(
      "SELECT COALESCE(MAX(display_order), -1) + 1 AS next FROM ops_training_videos"
    );
    return Number(row?.next ?? 0);
  }

  /* ---------------- operator-facing ---------------- */

  // Resolve the signed-in person's own operator record (by person, not data scope,
  // so a rider who also supervises still gets their own rider row).
  private async operatorForPerson(personId: string): Promise<{ operator_id: string; operator_class: string; training_gate_cleared_at: string | null } | null> {
    return this.db.one(
      `SELECT operator_id, operator_class, training_gate_cleared_at
       FROM ops_operators WHERE person_id = $1
       ORDER BY created_at DESC LIMIT 1`,
      [personId]
    );
  }

  private async videosForClass(operatorClass: string) {
    return this.db.many<any>(
      `SELECT training_video_id, youtube_video_id, title, audience, display_order, required
       FROM ops_training_videos
       WHERE audience = 'both' OR audience = $1
       ORDER BY display_order ASC, created_at ASC`,
      [operatorClass]
    );
  }

  private async completionMap(operatorId: string): Promise<Map<string, { started_at: string | null; completed_at: string | null }>> {
    const rows = await this.db.many<any>(
      "SELECT training_video_id, started_at, completed_at FROM ops_operator_training WHERE operator_id = $1",
      [operatorId]
    );
    return new Map(rows.map((row) => [row.training_video_id, { started_at: row.started_at, completed_at: row.completed_at }]));
  }

  // The operator's own training list (gate screen + rewatch tab): videos for their
  // class, in order, each with the YouTube id (returned only to this operator) and
  // their completion state.
  async operatorTraining(personId: string) {
    const operator = await this.operatorForPerson(personId);
    if (!operator) return { applicable: false, videos: [] };
    const videos = await this.videosForClass(operator.operator_class);
    const completion = await this.completionMap(operator.operator_id);
    return {
      applicable: true,
      cleared_at: operator.training_gate_cleared_at,
      videos: videos.map((video) => {
        const done = completion.get(video.training_video_id);
        return {
          training_video_id: video.training_video_id,
          youtube_video_id: video.youtube_video_id,
          title: video.title,
          required: Boolean(video.required),
          display_order: video.display_order,
          started_at: done?.started_at ?? null,
          completed_at: done?.completed_at ?? null
        };
      })
    };
  }

  // Gate decision used by the PWA at login. Clears (and locks in that clearance,
  // once) when there is nothing required outstanding, so later-added videos never
  // retro-block an operator who has already passed.
  async gateState(personId: string) {
    const operator = await this.operatorForPerson(personId);
    // A signed-in person with no operator record is not subject to the gate.
    if (!operator) return { applicable: false, cleared: true, outstanding: [] };
    if (operator.training_gate_cleared_at) return { applicable: true, cleared: true, outstanding: [] };

    const videos = await this.videosForClass(operator.operator_class);
    const completion = await this.completionMap(operator.operator_id);
    const outstanding = videos
      .filter((video) => video.required && !completion.get(video.training_video_id)?.completed_at)
      .map((video) => ({
        training_video_id: video.training_video_id,
        youtube_video_id: video.youtube_video_id,
        title: video.title,
        display_order: video.display_order
      }));

    if (outstanding.length === 0) {
      // First login with nothing (more) to watch → permanently cleared.
      await this.markCleared(operator.operator_id);
      return { applicable: true, cleared: true, outstanding: [] };
    }
    return { applicable: true, cleared: false, outstanding };
  }

  // Record that the operator finished a video (player "ended"). Idempotent. If this
  // completes the last outstanding required video, the gate is cleared and locked.
  async completeVideo(personId: string, trainingVideoId: string) {
    const operator = await this.operatorForPerson(personId);
    if (!operator) throw new NotFoundException("No operator record is linked to this account.");
    const video = await this.db.one<any>(
      "SELECT training_video_id, audience FROM ops_training_videos WHERE training_video_id = $1",
      [trainingVideoId]
    );
    if (!video) throw new NotFoundException("That training video does not exist.");
    if (video.audience !== "both" && video.audience !== operator.operator_class) {
      throw new BadRequestException("That training video is not assigned to your role.");
    }
    const now = this.now();
    await this.db.exec(
      `INSERT INTO ops_operator_training (operator_id, training_video_id, started_at, completed_at, updated_at)
       VALUES ($1, $2, $3, $3, $3)
       ON CONFLICT (operator_id, training_video_id)
       DO UPDATE SET completed_at = COALESCE(ops_operator_training.completed_at, EXCLUDED.completed_at),
                     started_at = COALESCE(ops_operator_training.started_at, EXCLUDED.started_at),
                     updated_at = EXCLUDED.updated_at`,
      [operator.operator_id, trainingVideoId, now]
    );
    return this.gateState(personId);
  }

  private async markCleared(operatorId: string) {
    await this.db.exec(
      "UPDATE ops_operators SET training_gate_cleared_at = $2, updated_at = $2 WHERE operator_id = $1 AND training_gate_cleared_at IS NULL",
      [operatorId, this.now()]
    );
  }

  /* ---------------- report (HR + supervisor-scoped) ---------------- */

  async report(scope: OpsDataScope) {
    const clauses: string[] = ["o.operator_status != 'archived'"];
    const params: unknown[] = [];
    if (!scope.unrestricted) {
      const visible: string[] = [];
      if (scope.amoeba_ids?.length) {
        const placeholders = scope.amoeba_ids.map((id) => { params.push(id); return `$${params.length}`; });
        visible.push(`o.amoeba_id IN (${placeholders.join(", ")})`);
      }
      if (scope.supervisor_person_id) {
        params.push(scope.supervisor_person_id);
        visible.push(`o.supervisor_person_id = $${params.length}`);
      }
      if (scope.supervisor_person_ids?.length) {
        const placeholders = scope.supervisor_person_ids.map((id) => { params.push(id); return `$${params.length}`; });
        visible.push(`o.supervisor_person_id IN (${placeholders.join(", ")})`);
      }
      if (scope.person_id) {
        params.push(scope.person_id);
        visible.push(`o.person_id = $${params.length}`);
      }
      clauses.push(visible.length ? `(${visible.join(" OR ")})` : "FALSE");
    }

    // Names live in the foundation DB (not this ops DB), so return person_id and
    // let the consuming console resolve the display name from its people list.
    const operators = await this.db.many<any>(
      `SELECT o.operator_id, o.person_id, o.operator_class, o.amoeba_id, o.training_gate_cleared_at
       FROM ops_operators o
       WHERE ${clauses.join(" AND ")}
       ORDER BY o.amoeba_id ASC, o.person_id ASC`,
      params
    );
    const videos = await this.db.many<any>(
      "SELECT training_video_id, title, audience, display_order, required FROM ops_training_videos ORDER BY display_order ASC, created_at ASC"
    );
    const completions = await this.db.many<any>(
      "SELECT operator_id, training_video_id, completed_at FROM ops_operator_training WHERE completed_at IS NOT NULL"
    );
    const doneByOperator = new Map<string, Map<string, string>>();
    for (const row of completions) {
      if (!doneByOperator.has(row.operator_id)) doneByOperator.set(row.operator_id, new Map());
      doneByOperator.get(row.operator_id)!.set(row.training_video_id, row.completed_at);
    }

    const rows = operators.map((operator) => {
      const applicable = videos.filter((video) => video.audience === "both" || video.audience === operator.operator_class);
      const required = applicable.filter((video) => video.required);
      const done = doneByOperator.get(operator.operator_id) || new Map();
      const requiredDone = required.filter((video) => done.has(video.training_video_id)).length;
      let status: "complete" | "in_progress" | "not_started" | "exempt";
      if (required.length === 0 || requiredDone === required.length) status = "complete";
      else if (done.size > 0) status = "in_progress";
      // Cleared the gate before these required videos applied (grandfathered at
      // launch, or passed earlier) — never re-gated, so not "not started".
      else if (operator.training_gate_cleared_at) status = "exempt";
      else status = "not_started";
      return {
        operator_id: operator.operator_id,
        person_id: operator.person_id,
        operator_class: operator.operator_class,
        amoeba_id: operator.amoeba_id,
        gate_cleared_at: operator.training_gate_cleared_at,
        required_total: required.length,
        required_done: requiredDone,
        status,
        videos: applicable.map((video) => ({
          training_video_id: video.training_video_id,
          title: video.title,
          required: Boolean(video.required),
          completed_at: done.get(video.training_video_id) || null
        }))
      };
    });
    return { data: rows };
  }
}
