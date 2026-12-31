"""Makes cutout-v1.bin, the model the extension downloads to cut out a user's photo.

    pip install onnx onnxruntime numpy
    curl -LO https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx
    python models/convert.py u2netp.onnx models/cutout-v1.bin

The network is U²-Netp (https://github.com/xuebinqin/U-2-Net, Apache-2.0). The file is
data only: a 4-byte header length, a JSON list of steps, then float16 weights. Only the
steps behind the first output are kept, in channels-last order, for TensorFlow.js.
"""

import hashlib
import json
import struct
import sys

import numpy as np
import onnx
import onnxruntime
from onnx import numpy_helper

SIZE = 320
# sha256 of the u2netp.onnx this was written for
SOURCE = "309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8"

source, target = sys.argv[1:3]
with open(source, "rb") as file:
    if hashlib.sha256(file.read()).hexdigest() != SOURCE:
        sys.exit("This isn't the expected u2netp.onnx")

model = onnx.load(source)
graph = model.graph
photo, wanted = graph.input[0].name, graph.output[0].name
constants = {tensor.name: numpy_helper.to_array(tensor) for tensor in graph.initializer}
made_by = {name: node for node in graph.node for name in node.output}
ONE_INPUT = ("Conv", "MaxPool", "Relu", "Sigmoid", "Resize")

# What the first output needs
needed, waiting = set(), [wanted]
while waiting:
    name = waiting.pop()
    node = made_by.get(name)
    if name in needed or node is None or node.op_type in ("Constant", "Shape"):
        continue
    needed.add(name)
    waiting += node.input[:1] if node.op_type in ONE_INPUT else node.input

# The size each Resize ends up with, read from one real run
resizes = [n for n in graph.node if n.op_type == "Resize" and n.output[0] in needed]
probe = onnx.load(source)
del probe.graph.output[1:]
probe.graph.output.extend(onnx.ValueInfoProto(name=n.output[0]) for n in resizes)
session = onnxruntime.InferenceSession(probe.SerializeToString())
results = session.run(None, {photo: np.zeros((1, 3, SIZE, SIZE), np.float32)})
sizes = {n.output[0]: r.shape[2:] for n, r in zip(resizes, results[1:])}

index, steps, weights, used = {photo: 0}, [], [], 0


def keep(values):
    global used
    weights.append(values.astype("<f2").tobytes())
    used += values.size
    return used - values.size


def step(name, *parts):
    steps.append(list(parts))
    index[name] = len(steps)


for node in graph.node:
    name = node.output[0]
    if name not in needed:
        continue
    options = {a.name: onnx.helper.get_attribute_value(a) for a in node.attribute}
    kind, start = node.op_type, index[node.input[0]]
    if kind == "Conv":
        assert options["strides"] == [1, 1] and options["group"] == 1
        kernel = constants[node.input[1]].transpose(2, 3, 1, 0)
        bias = constants[node.input[2]]
        dilation = options["dilations"][0]
        step(name, "conv", start, list(kernel.shape), dilation, keep(kernel), keep(bias))
    elif kind == "Relu":
        assert start == len(steps) and steps[-1][0] == "conv"
        steps[-1][0] = "convRelu"
        index[name] = start
    elif kind == "MaxPool":
        assert options["kernel_shape"] == options["strides"] == [2, 2]
        step(name, "pool", start)
    elif kind == "Resize":
        step(name, "resize", start, *map(int, sizes[name]))
    elif kind == "Concat":
        assert options["axis"] == 1
        step(name, "concat", *(index[i] for i in node.input))
    elif kind == "Add":
        step(name, "add", start, index[node.input[1]])
    elif kind == "Sigmoid":
        step(name, "sigmoid", start)
    else:
        sys.exit(f"Unknown step {kind}")

header = json.dumps({"version": 1, "size": SIZE, "ops": steps}, separators=(",", ":"))
header = header.encode()
header += b" " * (-len(header) % 4)
output = struct.pack("<I", len(header)) + header + b"".join(weights)
with open(target, "wb") as file:
    file.write(output)
print(len(output), "bytes, sha256", hashlib.sha256(output).hexdigest())
