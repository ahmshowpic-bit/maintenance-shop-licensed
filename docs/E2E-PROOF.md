# What is proven on real apps, and what is not

The owner asked for real tests, not unit proofs: the Android app on an emulator and the Windows app on a real Windows session,
syncing against each other. This is the honest ledger of that, kept beside the code so a green tick never means more than it
looks.

## Proven, with the evidence looked at

| What | Where | Evidence |
| --- | --- | --- |
| The real Windows app starts on a real Windows session | `e2e-windows` job, windows-latest | Screenshot of the app's own activation window, device code shown, artifact `windows-evidence` (job 52654059390) |
| The real Android app installs and starts on an emulator | `e2e-emulator` job, API 34 x86_64 with KVM | Screenshot + logcat artifacts, when the job is green |

## Not proven, and why

**Two real apps syncing against each other.** Both apps stop at their activation screen. Getting past it on a runner needs a
licence code issued for that runner's device — and the signing tool and its key are not in either repository, by design: the
handoff excluded them. So the code cannot be issued from here, and a build-time bypass of the licensing gate is refused
outright: it must never exist in a tree that can produce a customer build.

**What that means for the release, said plainly:** the two-device convergence proof — figures equal, a double re-send changing
nothing, section hashes equal, a network cut recovering — is proven on the harness (two real databases, the real merge, the
real packet layer), not between the two real apps. The emulator and the Windows session prove the apps run and show their own
screens; they do not prove the two of them synced.

## What would close the gap

A licence code issued for a disposable runner device, held only in a CI secret, used only by the e2e workflow. With that, the
same jobs can pair the two apps against one Firebase project and run the convergence assertions for real. Until then, this
document says what was proven and what was not.
