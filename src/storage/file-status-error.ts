/*
 * Copyright 2026 UBIK inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { UBIKError } from "../errors.js";

/**
 * A file, or an audio file's conversion, ended in a failure status:
 * ubik.audio().upload() could not give a converted audio file.
 */
export class FileStatusError extends UBIKError {
  /**
   * The status, as the API names it: a file's (FAILED_ANTIVIRUS,
   * TIMEOUT_SCANNING, DELETED…) or a conversion's (CONVERSION_ERROR,
   * TIMEOUT_CONVERTING_AUDIO…). Empty when the API answered that the
   * conversion failed without naming its status (HTTP 500 on its subscribe
   * route: it may also be a server error).
   */
  readonly status: string;
  /** The file whose status it is: the uploaded file, or the converted audio file. */
  readonly fileId: string;

  /**
   * @param statusCode 500 when the subscribe route answered that the file
   *   already failed; 0 when the status came in one of its messages
   */
  constructor(
    message: string,
    status: string,
    fileId: string,
    statusCode: number,
    requestId: string,
  ) {
    super(message, statusCode, requestId);
    this.name = "FileStatusError";
    this.status = status;
    this.fileId = fileId;
  }
}
