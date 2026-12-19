# Collector selected-volume evidence (draft)

The portable installer already owns the 90% policy and cleanup. The Collector may report its existing evidence on the existing authenticated Linux heartbeat; it cannot mount disks, run cleanup, or modify guard policy. This is the latest observation, not a historical log or SMART diagnosis. The root filesystem remains a separate measurement.

The Collector reader is OFF by default. On an approved isolated host only, the host administrator can set the exact 32-character lowercase hexadecimal portable installation ID as `portable_health_installation` in the existing root-owned Collector policy. The portable installation must already have opted into its existing `--collector-health` projection. Nothing is activated remotely. No filesystem paths or volume UUIDs are sent to the ERP. Only a validated recent cleanup receipt makes the UI show “recent cleanup reported.” The ERP display is not proof of a real cleanup until the host reports one.

The Docker view uses the existing host capability checks and passkey challenge/confirm. It offers only start and stop on an online host's advertised fixed slot. There is no standalone shell or generic Docker API, and a queued operation does not prove a running container. Ordinary service controls remain in Collector Nodes. Existing Cockpit and Collector allowlists still apply.
