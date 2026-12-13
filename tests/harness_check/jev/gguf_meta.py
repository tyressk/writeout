"""Dump GGUF metadata (no numpy). Usage: python gguf_meta.py FILE"""
import struct, sys
f = open(sys.argv[1], 'rb')
def rd(fmt): return struct.unpack('<' + fmt, f.read(struct.calcsize('<' + fmt)))[0]
def rstr(): n = rd('Q'); return f.read(n).decode('utf-8', 'replace')
SC = {0:'B',1:'b',2:'H',3:'h',4:'I',5:'i',6:'f',7:'?',10:'Q',11:'q',12:'d'}
def rval(t):
    if t in SC: return rd(SC[t])
    if t == 8: return rstr()
    if t == 9:
        et = rd('I'); n = rd('Q')
        return [rval(et) for _ in range(n)]
    raise ValueError(t)
assert f.read(4) == b'GGUF'
ver = rd('I'); nt = rd('Q'); nkv = rd('Q')
for _ in range(nkv):
    k = rstr(); t = rd('I'); v = rval(t)
    if k in ('tokenizer.ggml.tokens', 'tokenizer.ggml.merges', 'tokenizer.ggml.token_type'):
        print(k, f'<{len(v)} items>'); continue
    if 'template' in k:
        print('=====', k); print(v); continue
    s = repr(v); print(k, s[:300])
