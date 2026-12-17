import { Module } from "@nestjs/common";
import { AssistantController } from "./assistant.controller";
import { AssistantService } from "./assistant.service";

/**
 * The admin console's Claude assistant — read-only. Schema: db/drizzle/0107_admin_assistant.sql.
 * Env: ASSISTANT_ANTHROPIC_API_KEY (or ANTHROPIC_API_KEY), ASSISTANT_MODEL (default claude-sonnet-5-5),
 * ASSISTANT_MONTHLY_CAP_USD (default 50), ASSISTANT_EFFORT (default medium),
 * ASSISTANT_GITHUB_TOKEN (read-only, for the private repos and code search).
 */
@Module({
  controllers: [AssistantController],
  providers: [AssistantService],
})
export class AssistantModule {}
