#!/usr/bin/env python3
"""Decide how a team server host gets its worktree filesystem.

The planner accepts synthetic disk records. Nothing is written to disk.

Layouts and what the plan does:
  mounted      the mount exists                       -> nothing
  made         our filesystem exists, not mounted     -> mount it
  spare-disks  two or more empty disks of one size    -> Btrfs raid1 on them
  block-volume one empty disk, only with --single-volume (a team cloud box:
               the provider's block volume)            -> Btrfs on it
  full-root    mirrored root uses the whole disks     -> a Btrfs image file on
               root, only when the role gives a size (--image-gib); else refuse
  spare-space  root disks have unpartitioned space    -> refuse (no step yet)
  not-mirrored root is not on raid1                   -> refuse
  unknown      anything else                          -> refuse
A refusal changes nothing on the host.
"""

MOUNT = '/srv/openclaw-worktrees'
LABEL = 'openclaw-worktrees'
IMAGE = '/var/lib/openclaw-worktrees.img'
GIB = 1024 ** 3
MIN_DEVICE = 16 * GIB
# tasks/team-storage.yml asks for 32 GiB free on root after the layout.
ROOT_RESERVE = 32 * GIB


def _walk(node, trail=()):
    here = trail + (node,)
    yield node, here
    for child in node.get('children') or []:
        yield from _walk(child, here)


def _mounts(node):
    return [m for m in (node.get('mountpoints') or []) if m]


def plan(lsblk, root_avail, worktree_fstype, image_gib=0, image_exists=False, single_volume=False):
    """Return the plan for one host. Pure: no command, no file access."""
    def refuse(layout, reason):
        return {'layout': layout, 'action': 'refuse', 'reason': reason}

    if worktree_fstype:
        if worktree_fstype != 'btrfs':
            return refuse('unknown', f'{MOUNT} is mounted as {worktree_fstype}, not btrfs')
        return {'layout': 'mounted', 'action': 'none', 'reason': f'{MOUNT} is a Btrfs mount'}

    disks = [d for d in lsblk.get('blockdevices', []) if d.get('type') == 'disk' and int(d.get('size') or 0) >= MIN_DEVICE]
    root_disks, root_mirrored, labelled = [], False, []
    for disk in disks:
        for node, trail in _walk(disk):
            if '/' in _mounts(node):
                if disk not in root_disks:
                    root_disks.append(disk)
                root_mirrored = root_mirrored or any(n.get('type') == 'raid1' for n in trail)
            if node.get('label') == LABEL and node.get('fstype') == 'btrfs' and node['path'] not in labelled:
                labelled.append(node['path'])
    if not root_disks:
        return refuse('unknown', 'no disk holds the root filesystem')

    fstab = f'LABEL={LABEL} {MOUNT} btrfs noatime 0 0'
    if labelled:
        return {'layout': 'made', 'action': 'mount', 'fstab': fstab,
                'reason': 'the worktree filesystem exists on ' + ', '.join(sorted(labelled))}
    if image_exists:
        return {'layout': 'made', 'action': 'mount', 'fstab': f'{IMAGE} {MOUNT} btrfs loop,noatime 0 0',
                'reason': f'the worktree image {IMAGE} exists'}

    others = [d for d in disks if d not in root_disks]
    empty = [d for d in others if not d.get('children') and not d.get('fstype') and not _mounts(d)]
    if len(empty) != len(others):
        return refuse('unknown', 'a disk outside root has partitions, a filesystem or a mount')
    if len(empty) >= 2:
        if len({int(d['size']) for d in empty}) != 1:
            return refuse('unknown', 'the empty disks do not have one size')
        devices = sorted(d['path'] for d in empty)
        return {'layout': 'spare-disks', 'action': 'make', 'devices': devices, 'fstab': fstab,
                'mkfs': ['mkfs.btrfs', '--label', LABEL, '--data', 'raid1', '--metadata', 'raid1'] + devices,
                'reason': 'Btrfs raid1 on the empty disks ' + ', '.join(devices)}
    # A team cloud box (build team-cloud) has one root disk and one block
    # volume. The provider keeps the volume's copies, so the filesystem on it
    # is not mirrored here. Only the role turns this on, for that build.
    if single_volume and len(empty) == 1:
        device = empty[0]['path']
        return {'layout': 'block-volume', 'action': 'make', 'devices': [device], 'fstab': fstab,
                'mkfs': ['mkfs.btrfs', '--label', LABEL, device],
                'reason': f'Btrfs on the empty block volume {device}'}
    if not root_mirrored:
        return refuse('not-mirrored', 'root is not on a raid1 array, so no layout here is mirrored')
    if len(empty) == 1:
        return refuse('unknown', 'one empty disk only: a filesystem on it is not mirrored')

    def unpartitioned(disk):
        parts = [c for c in disk.get('children') or [] if c.get('type') == 'part']
        return int(disk['size']) - sum(int(p['size']) for p in parts) if parts else 0
    if all(unpartitioned(d) >= MIN_DEVICE for d in root_disks):
        return refuse('spare-space', 'the root disks have unpartitioned space; the partition step is not written')

    if image_gib <= 0:
        return refuse('full-root', 'mirrored root uses the whole disks; an image file on root needs an approved size')
    size = image_gib * GIB
    if size < MIN_DEVICE:
        return refuse('full-root', 'the approved image size is below 16 GiB')
    if root_avail - size < ROOT_RESERVE:
        return refuse('full-root', f'root has {root_avail // GIB} GiB free: not enough for a {image_gib} GiB image and the 32 GiB reserve')
    return {'layout': 'full-root', 'action': 'make', 'image': {'path': IMAGE, 'bytes': size},
            'fstab': f'{IMAGE} {MOUNT} btrfs loop,noatime 0 0',
            'mkfs': ['mkfs.btrfs', '--label', LABEL, IMAGE + '.new'],
            'reason': f'a {image_gib} GiB Btrfs image on mirrored root'}
