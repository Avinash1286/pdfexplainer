/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as actionGeneration from "../actionGeneration.js";
import type * as actionSchemas from "../actionSchemas.js";
import type * as activitySceneGeneration from "../activitySceneGeneration.js";
import type * as aiPageAnalysis from "../aiPageAnalysis.js";
import type * as aiSchemas from "../aiSchemas.js";
import type * as aiTutor from "../aiTutor.js";
import type * as audioStorage from "../audioStorage.js";
import type * as chat from "../chat.js";
import type * as chatActions from "../chatActions.js";
import type * as coverageValidator from "../coverageValidator.js";
import type * as demoFlag from "../demoFlag.js";
import type * as documents from "../documents.js";
import type * as googleCloudTts from "../googleCloudTts.js";
import type * as jsonRepair from "../jsonRepair.js";
import type * as lesson from "../lesson.js";
import type * as lessonPlanner from "../lessonPlanner.js";
import type * as pageTargets from "../pageTargets.js";
import type * as pdfExtract from "../pdfExtract.js";
import type * as processing from "../processing.js";
import type * as processingInternal from "../processingInternal.js";
import type * as quizzes from "../quizzes.js";
import type * as retry from "../retry.js";
import type * as simulationActions from "../simulationActions.js";
import type * as simulationGeneration from "../simulationGeneration.js";
import type * as simulations from "../simulations.js";
import type * as sketchActions from "../sketchActions.js";
import type * as sketchGeneration from "../sketchGeneration.js";
import type * as users from "../users.js";
import type * as vertexClient from "../vertexClient.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  actionGeneration: typeof actionGeneration;
  actionSchemas: typeof actionSchemas;
  activitySceneGeneration: typeof activitySceneGeneration;
  aiPageAnalysis: typeof aiPageAnalysis;
  aiSchemas: typeof aiSchemas;
  aiTutor: typeof aiTutor;
  audioStorage: typeof audioStorage;
  chat: typeof chat;
  chatActions: typeof chatActions;
  coverageValidator: typeof coverageValidator;
  demoFlag: typeof demoFlag;
  documents: typeof documents;
  googleCloudTts: typeof googleCloudTts;
  jsonRepair: typeof jsonRepair;
  lesson: typeof lesson;
  lessonPlanner: typeof lessonPlanner;
  pageTargets: typeof pageTargets;
  pdfExtract: typeof pdfExtract;
  processing: typeof processing;
  processingInternal: typeof processingInternal;
  quizzes: typeof quizzes;
  retry: typeof retry;
  simulationActions: typeof simulationActions;
  simulationGeneration: typeof simulationGeneration;
  simulations: typeof simulations;
  sketchActions: typeof sketchActions;
  sketchGeneration: typeof sketchGeneration;
  users: typeof users;
  vertexClient: typeof vertexClient;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
