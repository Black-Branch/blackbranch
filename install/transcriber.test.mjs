// The reference transcriber's tests (transcriber/, beside install/ in the public repository), run in
// the install job's shards and the public suites' install shards: the CI jobs that already run plain
// `node --test` with no npm install, which is all the transcriber needs. Not in a release (a release
// carries install/ but not transcriber/, and runs no tests).
import "../transcriber/transcriber.test.mjs";
