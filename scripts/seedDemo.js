require('dotenv').config();
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const User = require('../models/User');
//const Product = require('../models/Product');
const Escrow = require('../models/Escrow');
const Jurnal = require('../models/Jurnal');
const Lelang = require('../models/Lelang');
const ForwardContract = require('../models/ForwardContract');
const InputAllocation = require('../models/InputAllocation');
const { DEFAULT_WORKSPACE_ID } = require('../utils/workspace');
const { nextForwardContractNumber } = require('../services/forwardContractNumber.service');

const connectDB = async () => {
  await mongoose.connect(process.env.MONGO_URI, {
    maxPoolSize: 5,
    serverSelectionTimeoutMS: 5000,
    socketTimeoutMS: 45000,
    connectTimeoutMS: 10000
  });
};

const hashPassword = async (plainPassword) => {
  const salt = await bcrypt.genSalt(10);
  return bcrypt.hash(plainPassword, salt);
};

const upsertUser = async (selector, payload) => {
  const password = await hashPassword(payload.password);
  return User.findOneAndUpdate(
    selector,
    { $set: { ...payload, password } },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
  );
};

const main = async () => {
  if (!process.env.MONGO_URI) {
    throw new Error('MONGO_URI belum diisi di file .env');
  }

  await connectDB();

  await User.updateMany(
    { role: { $in: ['kopdes', 'pembeli', 'kios', 'logistik'] } },
    { $set: { role: 'kud' } }
  );

  const petani = await upsertUser(
    { email: 'petani.demo@agrocelebes.local' },
    {
      nama: 'Petani Demo',
      email: 'petani.demo@agrocelebes.local',
      password: 'DemoAkun123!',
      role: 'petani',
      workspace_id: DEFAULT_WORKSPACE_ID,
      no_hp: '081234567801',
      alamat: 'Desa Lawallu, Kabupaten Barru, Sulawesi Selatan',
      nama_perusahaan: '',
      koordinat_lokasi: { lat: -4.5454, lng: 120.3021 },
      profil_lahan: { luas_lahan_ha: 7, status_lahan: 'belum diverifikasi', cuaca_score: 1.1 },
      status_klaster: 'inti',
      isVerified: true
    }
  );

  const kud = await upsertUser(
    { email: 'kud.demo@agrocelebes.local' },
    {
      nama: 'KUD Demo',
      email: 'kud.demo@agrocelebes.local',
      password: 'DemoAkun123!',
      role: 'kud',
      workspace_id: DEFAULT_WORKSPACE_ID,
      no_hp: '081234567802',
      alamat: 'Desa Lawallu, Kabupaten Barru, Sulawesi Selatan',
      nama_perusahaan: 'Kopdes Desa Lawallu',
      isVerified: true
    }
  );

  const pabrik = await upsertUser(
    { email: 'pabrik.demo@agrocelebes.local' },
    {
      nama: 'Pabrik Demo',
      email: 'pabrik.demo@agrocelebes.local',
      password: 'DemoAkun123!',
      role: 'pabrik',
      workspace_id: DEFAULT_WORKSPACE_ID,
      no_hp: '081234567803',
      alamat: 'Makassar, Sulawesi Selatan',
      nama_perusahaan: 'PT Agro Pangan',
      isVerified: true
    }
  );

  const admin = await upsertUser(
    { email: 'admin.demo@agrocelebes.local' },
    {
      nama: 'Admin Demo',
      email: 'admin.demo@agrocelebes.local',
      password: 'DemoAkun123!',
      role: 'admin',
      workspace_id: null,
      no_hp: '081234567805',
      alamat: 'Makassar, Sulawesi Selatan',
      nama_perusahaan: 'AgroCelebes Admin',
      isVerified: true
    }
  );

  // KODE PRODUCT DISINI DIMATIKAN KARENA MODEL BELUM ADA/TIDAK DIPAKAI
  /*
  const product = await Product.findOneAndUpdate(
    ...
  );
  */

  await Jurnal.findOneAndUpdate(
    { petani_id: petani._id, tipe: 'kas', deskripsi: 'Pembelian pupuk demo' },
    {
      $set: {
        petani_id: petani._id,
        workspace_id: DEFAULT_WORKSPACE_ID,
        tipe: 'kas',
        jenis_kas: 'pengeluaran',
        tanggal: new Date().toISOString().slice(0, 10),
        deskripsi: 'Pembelian pupuk demo',
        nominal: 150000,
        status_selesai: false
      }
    },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
  );

  await Escrow.findOneAndUpdate(
    { komoditas: 'Gabah Premium Demo', petani_id: petani._id },
    {
      $set: {
        petani_id: petani._id,
        workspace_id: DEFAULT_WORKSPACE_ID,
        kud_id: kud._id,
        pabrik_id: pabrik._id,
        komoditas: 'Gabah Premium Demo',
        tonase: 15,
        nilai_kontrak: 108000000,
        status: 'pending',
        catatan: 'Data demo untuk alur verifikasi lahan sampai serah pupuk.'
      }
    },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
  );

  await Lelang.findOneAndUpdate(
    { workspace_id: DEFAULT_WORKSPACE_ID, kud_id: kud._id, komoditas: 'Gabah Premium Demo' },
    {
      $set: {
        workspace_id: DEFAULT_WORKSPACE_ID,
        kud_id: kud._id,
        komoditas: 'Gabah Premium Demo',
        tonase_target: 30,
        tonase_terkumpul: 15,
        petani_tergabung: [petani._id],
        status: 'open'
      }
    },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
  );

  let forwardContract = await ForwardContract.findOne({
    workspace_id: DEFAULT_WORKSPACE_ID,
    kopdes_id: kud._id,
    pabrik_id: pabrik._id,
    dp_amount_rp: 32435000,
    luas_inti_ha: 5.5,
    luas_buffer_ha: 1.5,
    kuota_ton: 30,
    harga_dasar_kg: 6487,
    status: { $in: ['draft', 'dp_uploaded', 'input_allocated', 'in_progress'] }
  });
  if (!forwardContract) {
    forwardContract = await ForwardContract.create({
      workspace_id: DEFAULT_WORKSPACE_ID,
      nomor_kontrak: await nextForwardContractNumber(),
      kopdes_id: kud._id,
      pabrik_id: pabrik._id,
      kuota_ton: 30,
      harga_dasar_kg: 6487,
      dp_amount_rp: 32435000,
      luas_inti_ha: 5.5,
      luas_buffer_ha: 1.5,
      status: 'input_allocated',
      total_alokasi_pupuk_rp: 1200000,
      total_alokasi_upah_rp: 600000
    });
  } else {
    if (forwardContract.status === 'draft' || forwardContract.status === 'dp_uploaded') {
      forwardContract.status = 'input_allocated';
    }
    forwardContract.total_alokasi_pupuk_rp = 1200000;
    forwardContract.total_alokasi_upah_rp = 600000;
    await forwardContract.save();
  }

  const demoAllocations = [
    {
      jenis: 'saprotan_pupuk',
      jumlah_rp: 1200000,
      kuantitas_fisik: 30,
      satuan: 'karung'
    },
    {
      jenis: 'talangan_upah',
      jumlah_rp: 600000,
      kuantitas_fisik: 40,
      satuan: 'jam'
    }
  ];
  for (const allocation of demoAllocations) {
    await InputAllocation.findOneAndUpdate(
      {
        workspace_id: DEFAULT_WORKSPACE_ID,
        contract_id: forwardContract._id,
        petani_id: petani._id,
        jenis: allocation.jenis
      },
      {
        $set: {
          ...allocation,
          workspace_id: DEFAULT_WORKSPACE_ID,
          contract_id: forwardContract._id,
          petani_id: petani._id,
          status: 'allocated'
        }
      },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
    );
  }

  const counts = {
    users: await User.countDocuments({ workspace_id: DEFAULT_WORKSPACE_ID }),
    adminUsers: await User.countDocuments({ role: 'admin', workspace_id: null }),
    escrows: await Escrow.countDocuments({ workspace_id: DEFAULT_WORKSPACE_ID }),
    jurnals: await Jurnal.countDocuments({ workspace_id: DEFAULT_WORKSPACE_ID }),
    lelangs: await Lelang.countDocuments({ workspace_id: DEFAULT_WORKSPACE_ID }),
    forwardContracts: await ForwardContract.countDocuments({ workspace_id: DEFAULT_WORKSPACE_ID }),
    inputAllocations: await InputAllocation.countDocuments({ workspace_id: DEFAULT_WORKSPACE_ID })
  };

  console.log('Demo data seeded successfully.');
  console.log('Petani:', petani.email);
  console.log('KUD:', kud.email);
  console.log('Pabrik:', pabrik.email);
  console.log('Admin:', admin.email);
  console.log('Forward Contract:', forwardContract.nomor_kontrak);
  console.log('Workspace record counts:', counts);
  // console.log('Produk demo:', product.nama_komoditas); // Dimatikan

  await mongoose.disconnect();
};

main().catch(async (error) => {
  console.error('Seed demo gagal:', error.message);
  try {
    await mongoose.disconnect();
  } catch (_) {
    // ignore disconnect errors
  }
  process.exit(1);
});